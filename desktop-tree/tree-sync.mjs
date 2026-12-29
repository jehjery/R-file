import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { constants, existsSync, createReadStream } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { request as httpRequest } from 'node:http';
import { createServer as createTcpServer, isIPv4 } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { localSendPaths } from './tree-localsend.mjs';
import {
  encodeRemoteInvitation,
  openPairing,
  openPairingTunnel,
  redeemRemoteInvitation,
  sealPairing,
} from './tree-sync-remote.mjs';

const run = promisify(execFile);
const invitationPeriod = 5 * 60 * 1000;
const deviceIdPattern = /^[A-Z2-7]{7}(?:-[A-Z2-7]{7}){7}$/;
const folderIdPattern = /^rfile-[a-f0-9]{16}$/;
const fastSyncSettings = { fsWatcherEnabled: true, fsWatcherDelayS: 0.25, pullerDelayS: 0.25 };
const historyLimit = 500;
const localOperations = new Map([
  ['added', 'create'],
  ['modified', 'update'],
  ['deleted', 'delete'],
]);
const syncOperations = new Set(['update', 'metadata', 'delete']);
const privateAddressPattern =
  /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)(?:\d{1,3}\.)?\d{1,3}\.\d{1,3}$/;
const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;

function privateAddress(address) {
  return typeof address === 'string' && privateAddressPattern.test(address) && isIPv4(address);
}

const syncMetadata = /^\.st(?:folder|ignore|versions)$|^\.syncthing\..*\.tmp$/i;

function selectionRules(names) {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 100 ||
    names.some(
      name =>
        typeof name !== 'string' ||
        !name ||
        Buffer.byteLength(name) > 255 ||
        syncMetadata.test(name) ||
        /[\\/:*?"<>|\[\]{}\p{Cc}]/u.test(name) ||
        /^[ ]|[. ]$/.test(name) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
    ) ||
    new Set(names.map(name => name.normalize().toLowerCase())).size !== names.length
  )
    throw Error('Invalid selection');
  return (
    [...names]
      .sort()
      .map(name => '!/' + name + '\n')
      .join('') + '*\n'
  );
}

export function queueNames(queues) {
  const names = new Set();
  for (const queue of queues) {
    for (const group of [queue?.progress, queue?.queued, queue?.rest]) {
      if (!Array.isArray(group)) continue;
      for (const item of group) {
        if (typeof item?.name === 'string' && item.name) names.add(item.name);
        if (names.size === 100) return [...names];
      }
    }
  }
  return [...names];
}

export async function prepareDirect(paths) {
  const files = await localSendPaths(paths);
  if (!files.length) throw Error('Invalid selection');
  const path = dirname(files[0]);
  if (files.some(file => dirname(file) !== path)) throw Error('Select items from one folder');
  const names = files.map(file => basename(file));
  selectionRules(names);
  if (files.length === 1 && (await lstat(files[0])).isDirectory())
    return { path: files[0], names, wholeFolder: true };
  return { path, names };
}

async function fileDigest(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe selection');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// The older file picker wrote sorted, literal !/name lines followed by *.
function selectedNames(rules) {
  const text = rules.replaceAll('\r\n', '\n');
  const names = text
    .split('\n')
    .slice(0, -2)
    .map(line => line.slice(2));
  try {
    if (selectionRules(names) === text) return names;
  } catch {
    // Manual Syncthing patterns do not necessarily contain valid file names.
  }
  return undefined;
}

async function oldFolderFilter(path, state) {
  const marker = join(path, '.stignore');
  const info = await lstat(marker).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.size > 32768) throw Error('Different selection');
  const bytes = await readFile(marker);
  const names = selectedNames(bytes.toString('utf8'));
  if (!names || !Buffer.from(bytes.toString('utf8')).equals(bytes))
    throw Error('Different selection');

  // Older releases had no receipt. Never expose previously excluded items
  // based on a pattern match alone.
  if ((await readdir(path)).some(item => item !== '.stignore' && !names.includes(item))) {
    const digest = createHash('sha256')
      .update(path + '\0')
      .update(bytes)
      .digest('hex');
    let owned = false;
    for (const file of await readdir(state)) {
      if (!/^rfile-[a-f0-9]{16}\.rules$/.test(file)) continue;
      if ((await readFile(join(state, file), 'utf8')) === digest) {
        owned = true;
        break;
      }
    }
    if (!owned) throw Error('Different selection');
  }
  return bytes;
}

async function validateLocation(config, direct, root, state) {
  const { path, names, receiving, wholeFolder } = direct;
  const rules = selectionRules(names);
  if (
    !isAbsolute(path) ||
    dirname(path) === path ||
    relative(path, await realpath(path)) ||
    !(await lstat(path)).isDirectory()
  )
    throw Error('Unsafe directory');
  const match = config.folders.find(
    f =>
      f.path === path &&
      folderIdPattern.test(f.id) &&
      f.markerName === (wholeFolder ? '.stfolder' : '.stignore')
  );
  const inside = (parent, child) => {
    const offset = relative(parent, child);
    return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
  };
  if (
    [state, root, ...config.folders.filter(f => f !== match).map(f => f.path)].some(
      other => inside(path, other) || inside(other, path)
    )
  )
    throw Error('Overlapping paths');
  const marker = join(path, '.stignore');
  if (wholeFolder) {
    if (names.length !== 1 || (match && existsSync(marker))) throw Error('Different selection');
    if (!match) {
      if (existsSync(join(path, '.stfolder'))) throw Error('Different selection');
      const filter = await oldFolderFilter(path, state);
      if (
        'oldFilter' in direct &&
        (filter ? !direct.oldFilter || !filter.equals(direct.oldFilter) : direct.oldFilter)
      )
        throw Error('Different selection');
      direct.oldFilter = filter;
    }
    return match;
  }
  if (match || existsSync(marker)) {
    const info = await lstat(marker);
    if (!info.isFile() || info.nlink !== 1 || (await readFile(marker, 'utf8')) !== rules)
      throw Error('Different selection');
  }
  for (const name of names) {
    const info = await lstat(join(path, name)).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (receiving && !match && info) {
      if (
        !direct.confirmed?.has(name) ||
        !info.isFile() ||
        info.nlink !== 1 ||
        (await fileDigest(join(path, name))) !== direct.confirmed.get(name)
      )
        throw Error('Destination exists');
    }
    if (!receiving && !info) throw Error('Missing source');
    if (info && !(info.isDirectory() || (info.isFile() && info.nlink === 1)))
      throw Error('Unsafe selection');
  }
  return match;
}

async function writeRules({ path, names }, receipt) {
  const marker = join(path, '.stignore');
  const rules = selectionRules(names);
  if (!existsSync(marker)) {
    await writeFile(marker, rules, { flag: 'wx' });
    await writeFile(
      receipt,
      createHash('sha256')
        .update(path + '\0' + rules)
        .digest('hex')
    );
  } else if ((await readFile(marker, 'utf8')) !== rules) throw Error('Different selection');
}

async function readJson(message) {
  const chunks = [];
  let length = 0;
  for await (const chunk of message) {
    length += chunk.length;
    if (length > 65536) throw Error('Pairing message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function listen(server, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

export function decodeInvitation(code) {
  const encoded = typeof code === 'string' && /^RFILE1\.([A-Za-z0-9_-]{1,1800})$/.exec(code.trim());
  if (!encoded) throw Error('Invalid invitation');
  const { hosts, port, pin, token } = JSON.parse(Buffer.from(encoded[1], 'base64url'));
  if (
    !Array.isArray(hosts) ||
    hosts.length < 1 ||
    hosts.length > 8 ||
    !hosts.every(privateAddress) ||
    !validPort(port) ||
    typeof pin !== 'string' ||
    !/^[A-F\d:]{95}$/.test(pin) ||
    typeof token !== 'string' ||
    !/^[a-f\d]{64}$/.test(token)
  ) {
    throw Error('Invalid invitation');
  }
  return { hosts, port, pin, token };
}

async function connectWithPin(host, port, pin) {
  return new Promise((resolve, reject) => {
    // A peer uses a self-signed certificate. Verify the fingerprint from the
    // invitation before the caller can send the secret over this socket.
    const socket = tlsConnect({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    socket.once('error', reject);
    socket.setTimeout(3500, () => socket.destroy(Error('Pairing connection timed out')));
    socket.once('secureConnect', () => {
      if (socket.getPeerCertificate().fingerprint256 !== pin) {
        socket.destroy(Error('Pairing certificate mismatch'));
        return;
      }
      resolve(socket);
    });
  });
}

async function redeemInvitation(host, invitation, local, phase) {
  const socket = await connectWithPin(host, invitation.port, invitation.pin);
  try {
    return await new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          hostname: host,
          port: invitation.port,
          method: 'POST',
          path: '/pair',
          headers: { 'Content-Type': 'application/json', Connection: 'close' },
          createConnection: () => socket,
        },
        response => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(Error('Invitation rejected'));
            return;
          }
          readJson(response).then(peer => resolve({ ...peer, host }), reject);
        }
      );
      request.setTimeout(10000, () => request.destroy(Error('Pairing timed out')));
      request.on('error', reject);
      request.end(
        JSON.stringify({ phase, token: invitation.token, deviceID: local.id, port: local.port })
      );
    });
  } finally {
    socket.destroy();
  }
}

function deviceName(devices, id) {
  if (!id) return undefined;
  return devices.find(d => d.deviceID.startsWith(id))?.name?.trim() || id.slice(0, 7);
}

export function createDeviceSync({ state, root, binary, tunnel = openPairingTunnel }) {
  let engine;
  let startup;
  let invitation;
  let stopping = false;
  const unshared = new Map();
  const pairedAt = new Map();
  // Serialize config writes so adding a computer cannot replace concurrent changes.
  let saveTail = Promise.resolve();
  const isManagedFolder = folder =>
    typeof folder?.path === 'string' &&
    folderIdPattern.test(folder.id) &&
    (relative(root, folder.path) === folder.id ||
      (['.stignore', '.stfolder'].includes(folder.markerName) && isAbsolute(folder.path)));
  const logPath = join(state, 'rfile-history.json');
  const readHistory = async () => {
    try {
      const data = JSON.parse(await readFile(logPath, 'utf8'));
      return Array.isArray(data) ? data.slice(0, historyLimit) : [];
    } catch {
      return [];
    }
  };
  const writeHistory = async entries => {
    const next = logPath + '.next';
    await writeFile(next, JSON.stringify(entries), { mode: 0o600 });
    await rename(next, logPath);
  };
  const appendHistory = async (kind, folder, actor, item) => {
    const entries = [
      { kind, folder, actor, item, time: new Date().toISOString() },
      ...(await readHistory()),
    ];
    await writeHistory(entries.slice(0, historyLimit));
  };

  async function startEngine() {
    const env = {
      ...process.env,
      GOMEMLIMIT: process.env.GOMEMLIMIT || '96MiB',
      STNODEFAULTFOLDER: '1',
    };
    const configPath = join(state, 'config.xml');
    await mkdir(state, { recursive: true });
    if (!existsSync(configPath)) {
      await run(binary, ['generate', '--home', state], {
        env,
        windowsHide: true,
        timeout: 10000,
      });
    }
    const config = await readFile(configPath, 'utf8');
    const key = /<apikey>([\w-]+)<\/apikey>/.exec(config)?.[1];
    if (!key) throw Error('Missing local Syncthing credentials');
    const probe = createTcpServer();
    const port = await listen(probe, '127.0.0.1');
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(
      binary,
      [
        'serve',
        '--no-restart',
        '--no-browser',
        '--no-upgrade',
        '--home',
        state,
        '--gui-address',
        base,
      ],
      {
        env,
        stdio: 'ignore',
        windowsHide: true,
      }
    );
    const closed = new Promise(resolve => child.once('close', () => resolve(true)));
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    child.once('exit', () => {
      failed = true;
      if (engine?.child === child) engine = undefined;
    });
    const api = async (path, method = 'GET', body) => {
      const response = await fetch(base + '/rest/' + path, {
        method,
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw Error('Syncthing API rejected the request');
      const text = await response.text();
      return text ? JSON.parse(text) : undefined;
    };
    for (let attempt = 0; attempt < 50 && !failed; attempt++) {
      const status = await api('system/status').catch(() => undefined);
      const address = Object.entries(status?.connectionServiceStatus ?? {}).find(
        ([address, listener]) => address.startsWith('tcp:') && listener.lanAddresses?.length
      )?.[0];
      const syncPort = address ? Number(new URL(address).port) : 0;
      if (deviceIdPattern.test(status?.myID ?? '') && validPort(syncPort)) {
        try {
          const folders = await api('config/folders');
          for (const folder of folders.filter(isManagedFolder)) {
            if (Object.entries(fastSyncSettings).some(([key, value]) => folder[key] !== value)) {
              await api('config/folders/' + folder.id, 'PATCH', fastSyncSettings);
            }
          }
        } catch {
          // A transient configuration failure must not stop existing transfers.
        }
        engine = { child, closed, api, id: status.myID, port: syncPort, historyCursors: [0, 0] };
        return engine;
      }
      await delay(200);
    }
    child.kill();
    throw Error('Syncthing did not start');
  }

  async function ready() {
    if (engine) return engine;
    startup ??= startEngine().finally(() => {
      startup = undefined;
    });
    return startup;
  }

  function addPeer(local, deviceID, folderID, host, port, direct) {
    const save = saveTail.then(async () => {
      if (
        !deviceIdPattern.test(deviceID) ||
        deviceID === local.id ||
        !folderIdPattern.test(folderID) ||
        (host !== null && (!privateAddress(host) || !validPort(port)))
      ) {
        throw Error('Invalid pairing device or folder');
      }
      const config = await local.api('config');
      const existing = config.folders.find(folder => folder.id === folderID);
      const knownPeer = existing?.devices.some(device => device.deviceID === deviceID);
      if (existing && !knownPeer && (!direct || direct.receiving)) {
        throw Error('Folder identifier already in use');
      }
      if (direct) {
        const match = await validateLocation(config, direct, root, state);
        if ((existing || match) && (!match || match.id !== folderID))
          throw Error('Folder mismatch');
      } else if (existing?.markerName === '.stignore') throw Error('Selection required');
      if (knownPeer) return;
      if (!config.devices.some(device => device.deviceID === deviceID)) {
        const device = await local.api('config/defaults/device');
        config.devices.push({
          ...device,
          deviceID,
          addresses: host === null ? ['dynamic'] : ['tcp://' + host + ':' + port, 'dynamic'],
        });
      }
      if (existing) {
        existing.devices.push({ deviceID });
      } else {
        const folder = await local.api('config/defaults/folder');
        const path = direct ? direct.path : join(root, folderID);
        if (!direct) await mkdir(path, { recursive: true });
        else if (!direct.wholeFolder) await writeRules(direct, join(state, folderID + '.rules'));
        config.folders.push({
          ...folder,
          ...fastSyncSettings,
          id: folderID,
          path,
          label: direct ? 'R-file · ' + basename(path) : 'R-file ' + folderID.slice(-8),
          type: 'sendreceive',
          ignorePerms: true,
          devices: [{ deviceID: local.id }, { deviceID }],
          ...(direct
            ? {
                maxConflicts: -1,
                markerName: direct.wholeFolder ? '.stfolder' : '.stignore',
                versioning: { ...folder.versioning, type: '' },
              }
            : { versioning: { ...folder.versioning, type: 'simple', params: { keep: '5' } } }),
        });
      }
      // Preview and cancelled invitations never touch the selected directory.
      const previous = direct?.oldFilter;
      if (previous) {
        const marker = join(direct.path, '.stignore');
        const backup = join(state, folderID + '-' + Date.now() + '.stignore.bak');
        await writeFile(backup, previous, { flag: 'wx', mode: 0o600 });
        if (
          !(await readFile(backup)).equals(previous) ||
          !(await oldFolderFilter(direct.path, state))?.equals(previous) ||
          existsSync(join(direct.path, '.stfolder'))
        )
          throw Error('Different selection');
        await unlink(marker);
      }
      try {
        await local.api('config', 'PUT', config);
      } catch (error) {
        if (previous)
          await writeFile(join(direct.path, '.stignore'), previous, { flag: 'wx', mode: 0o600 });
        throw error;
      }
      pairedAt.set(folderID + deviceID, Date.now());
      unshared.delete(folderID + deviceID);
      await appendHistory(
        'paired',
        folderID,
        deviceName(config.devices, local.id),
        deviceName(config.devices, deviceID)
      ).catch(() => {});
    });
    saveTail = save.catch(() => {});
    return save;
  }

  async function disconnect(folderID, peerID) {
    if (typeof folderID !== 'string' || !folderIdPattern.test(folderID))
      throw Error('Invalid sync folder');
    const local = await ready();
    const save = saveTail.then(async () => {
      const folder = await local.api('config/folders/' + folderID);
      if (!isManagedFolder(folder)) throw Error('Unknown sync folder');
      const peers = folder.devices.filter(d => d.deviceID !== local.id);
      const devices = await local.api('config/devices');
      const actor = deviceName(devices, peerID ?? local.id);
      if (peerID) {
        if (!peers.some(d => d.deviceID === peerID)) return;
        const links = await local.api('system/connections');
        if (
          !links.connections?.[peerID]?.connected ||
          (await local.api('db/completion?folder=' + folderID + '&device=' + peerID))
            .remoteState !== 'notSharing'
        )
          return;
        if (peers.length > 1) {
          folder.devices = folder.devices.filter(d => d.deviceID !== peerID);
          await local.api('config/folders/' + folderID, 'PUT', folder);
          await appendHistory('disconnected', folderID, actor, folder.path);
          return;
        }
      }
      await local.api('config/folders/' + folderID, 'DELETE');
      // Only retire an unchanged filter created for this exact pairing.
      const receipt = join(state, folderID + '.rules');
      if (folder.markerName === '.stignore' && existsSync(receipt)) {
        const marker = join(folder.path, '.stignore');
        const info = await lstat(marker).catch(() => null);
        if (info?.isFile() && info.nlink === 1) {
          const rules = await readFile(marker);
          if (
            createHash('sha256')
              .update(folder.path + '\0')
              .update(rules)
              .digest('hex') === (await readFile(receipt, 'utf8'))
          ) {
            await writeFile(join(state, folderID + '-' + Date.now() + '.stignore.bak'), rules, {
              flag: 'wx',
            });
            if ((await readFile(marker)).equals(rules)) await unlink(marker);
          }
        }
      }
      await appendHistory('disconnected', folderID, actor, folder.path).catch(() => {});
    });
    saveTail = save.catch(() => {});
    await save;
  }

  async function closeInvitation() {
    if (!invitation) return;
    const { transfer, relay } = invitation;
    clearTimeout(invitation.timer);
    invitation.server.close();
    invitation.server.closeAllConnections();
    relay?.stop();
    invitation = undefined;
    await transfer?.catch(() => {});
  }

  return {
    root,
    paired: () => invitation?.paired === true,
    async panel(selectedFolder, background = false) {
      if (!engine && !startup)
        return { folders: [], history: background ? [] : await readHistory() };
      const local = await ready();
      const [folders, devices, connections, ...eventStreams] = await Promise.all([
        local.api('config/folders'),
        local.api('config/devices'),
        local.api('system/connections').catch(() => ({})),
        ...['events', 'events/disk'].map((endpoint, index) =>
          local
            .api(endpoint + '?limit=500&timeout=1&since=' + local.historyCursors[index])
            .catch(() => [])
        ),
      ]);
      let owned = folders.filter(isManagedFolder);
      const here = deviceName(devices, local.id);
      // Confirm the remote unshare twice on a live link. Offline and
      // paused peers keep their configuration, even after an app restart.
      const departed = [];
      const completions = new Map();
      for (const folder of owned) {
        for (const { deviceID } of folder.devices) {
          if (deviceID === local.id) continue;
          const key = folder.id + deviceID;
          if (!connections.connections?.[deviceID]?.connected) {
            unshared.delete(key);
            continue;
          }
          const status = await local
            .api('db/completion?folder=' + folder.id + '&device=' + deviceID)
            .catch(() => null);
          completions.set(key, status);
          if (status?.remoteState !== 'valid' && Date.now() - (pairedAt.get(key) ?? 0) < 10000)
            continue;
          pairedAt.delete(key);
          if (status?.remoteState !== 'notSharing') unshared.delete(key);
          else if (!unshared.has(key)) unshared.set(key, Date.now());
          else if (Date.now() - unshared.get(key) >= 2000) {
            departed.push([folder.id, deviceID]);
            unshared.delete(key);
          }
        }
      }
      for (const [id, peer] of departed) await disconnect(id, peer);
      if (departed.length) owned = (await local.api('config/folders')).filter(isManagedFolder);
      const remoteChanges = new Map(
        eventStreams
          .flat()
          .filter(e => e.type === 'RemoteChangeDetected' && e.data?.path)
          .map(e => [e.data.folder + '\0' + e.data.path, e.data])
      );

      const activeFolder = owned.find(folder => folder.id === selectedFolder);
      const remotePeers =
        activeFolder?.devices.filter(device => device.deviceID !== local.id) ?? [];
      const queues =
        activeFolder &&
        Promise.all([
          local.api('db/need?perpage=100&folder=' + activeFolder.id).catch(() => null),
          ...remotePeers.map(({ deviceID }) =>
            connections.connections?.[deviceID]?.connected
              ? local
                  .api(
                    'db/remoteneed?perpage=100&folder=' +
                      activeFolder.id +
                      '&device=' +
                      encodeURIComponent(deviceID)
                  )
                  .catch(() => null)
              : null
          ),
        ]);
      const progress =
        activeFolder &&
        Promise.all([
          local.api('db/completion?folder=' + activeFolder.id).catch(() => null),
          ...remotePeers.map(({ deviceID }) =>
            connections.connections?.[deviceID]?.connected
              ? (completions.get(activeFolder.id + deviceID) ??
                local
                  .api(
                    'db/completion?folder=' +
                      activeFolder.id +
                      '&device=' +
                      encodeURIComponent(deviceID)
                  )
                  .catch(() => null))
              : null
          ),
        ]);
      const changes = eventStreams.flat().flatMap(({ type, data, time }) => {
        if (
          !owned.some(folder => folder.id === data?.folder) ||
          !Number.isFinite(Date.parse(time))
        ) {
          return [];
        }
        if (type === 'LocalChangeDetected') {
          const operation = localOperations.get(data.action);
          return operation && typeof data.path === 'string'
            ? [
                {
                  kind: 'local',
                  actor: here,
                  operation,
                  folder: data.folder,
                  item: data.path.slice(0, 512),
                  time,
                },
              ]
            : [];
        }
        if (type !== 'ItemFinished') return [];
        const remote = remoteChanges.get(data.folder + '\0' + data.item);
        const peers = owned
          .find(f => f.id === data.folder)
          .devices.filter(d => d.deviceID !== local.id);
        const actor = deviceName(
          devices,
          remote?.modifiedBy ?? (peers.length === 1 ? peers[0].deviceID : undefined)
        );
        return [
          {
            kind: data.error ? 'error' : 'finished',
            actor,
            target: here,
            folder: data.folder,
            item: typeof data.item === 'string' ? data.item.slice(0, 512) : '',
            time,
            operation:
              data.action === 'update' && remote?.action === 'added'
                ? 'create'
                : syncOperations.has(data.action)
                  ? data.action
                  : undefined,
          },
        ];
      });
      const save = saveTail.then(async () => {
        if (!changes.length) return background ? [] : readHistory();
        const recent = await readHistory();
        const distinct = new Map(
          [...recent, ...changes].map(entry => [
            JSON.stringify([entry.kind, entry.folder, entry.item, entry.time]),
            entry,
          ])
        );
        const merged = [...distinct.values()]
          .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
          .slice(0, historyLimit);
        if (JSON.stringify(merged) !== JSON.stringify(recent)) {
          await writeHistory(merged).catch(() => {});
        }
        return merged;
      });
      saveTail = save.catch(() => {});
      const savedHistory = await save;
      const [incoming, ...outgoing] = queues ? await queues : [];
      let selected;
      if (activeFolder?.markerName === '.stignore') {
        const marker = join(activeFolder.path, '.stignore');
        const info = await lstat(marker).catch(() => null);
        if (info?.isFile() && info.size <= 32768) {
          const rules = await readFile(marker, 'utf8').catch(() => '');
          selected = selectedNames(rules);
        }
      }
      const [localCompletion, ...peerCompletions] = progress ? await progress : [];
      for (const [index, events] of eventStreams.entries()) {
        const lastId = events.at(-1)?.id;
        if (Number.isSafeInteger(lastId)) {
          local.historyCursors[index] = Math.max(local.historyCursors[index], lastId);
        }
      }
      return {
        folders: owned.map(folder => ({
          id: folder.id,
          label: folder.label,
          path: folder.path,
          machines: [
            here,
            ...folder.devices
              .filter(d => d.deviceID !== local.id)
              .map(d => deviceName(devices, d.deviceID)),
          ],
          selected: folder === activeFolder ? selected : undefined,
          progress:
            folder === activeFolder && localCompletion
              ? {
                  items: localCompletion.globalItems,
                  receiving: queueNames([incoming]),
                  sending: queueNames(outgoing),
                  incoming: localCompletion.needItems + localCompletion.needDeletes,
                  outgoing:
                    peerCompletions.length && peerCompletions.every(p => p?.remoteState === 'valid')
                      ? peerCompletions.reduce((sum, p) => sum + p.needItems + p.needDeletes, 0)
                      : undefined,
                }
              : undefined,
          connected: folder.devices.some(
            device =>
              device.deviceID !== local.id &&
              connections.connections?.[device.deviceID]?.connected === true
          ),
        })),
        history: savedHistory,
      };
    },
    async openFolder(folderID) {
      if (!existsSync(root) && !engine && !startup) return null;
      if (folderID && (typeof folderID !== 'string' || !folderIdPattern.test(folderID)))
        return null;
      if (!folderID && !engine && !startup) return root;
      const local = await ready();
      const folders = (await local.api('config/folders')).filter(isManagedFolder);
      const target = folderID
        ? folders.find(folder => folder.id === folderID)
        : folders.length === 1
          ? folders[0]
          : { path: root };
      return target && (await lstat(target.path).catch(() => null))?.isDirectory()
        ? target.path
        : null;
    },
    disconnect: folderID => disconnect(folderID),
    async bindFiles(previousID, directory, names) {
      if (
        !folderIdPattern.test(previousID) ||
        !isAbsolute(directory) ||
        !Array.isArray(names) ||
        !names.length ||
        names.some(
          name =>
            typeof name !== 'string' ||
            !/^[\p{L}\p{N}_()-][\p{L}\p{N} ._()-]*$/u.test(name) ||
            /[. ]$/.test(name)
        ) ||
        new Set(names.map(name => name.toLowerCase())).size !== names.length
      )
        throw Error('Invalid direct selection');
      const path = await realpath(directory);
      if (relative(path, directory) || !(await lstat(directory)).isDirectory())
        throw Error('Unsafe directory');
      const local = await ready();
      const config = await local.api('config');
      const previous = config.folders.find(folder => folder.id === previousID);
      const sorted = [...names].sort();
      const id =
        'rfile-' +
        createHash('sha256')
          .update(JSON.stringify([previousID, sorted]))
          .digest('hex')
          .slice(0, 16);
      const rules = [...sorted.map(name => '!/' + name), '*', ''].join('\n');
      const marker = join(path, '.stignore');
      const existing = config.folders.find(folder => folder.id === id);
      if (
        existing &&
        existing.path === path &&
        existing.markerName === '.stignore' &&
        (await lstat(marker)).isFile() &&
        (await readFile(marker, 'utf8')) === rules
      )
        return id;
      if (!previous || !isManagedFolder(previous) || previous.devices.length !== 2 || existing)
        throw Error('Check original pairing');
      const inside = (parent, child) => {
        const offset = relative(parent, child);
        return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
      };
      if (
        [state, root, ...config.folders.map(folder => folder.path)].some(
          other => inside(other, path) || inside(path, other)
        )
      )
        throw Error('Overlapping paths');
      for (const name of names) {
        const info = await lstat(join(path, name)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Unsafe file');
      }
      await writeFile(marker, rules, { flag: 'wx' });
      const folder = await local.api('config/defaults/folder');
      config.folders = config.folders.filter(item => item.id !== previousID);
      config.folders.push({
        ...folder,
        ...fastSyncSettings,
        id,
        path,
        label: 'R-file · ' + basename(path),
        markerName: '.stignore',
        type: 'sendreceive',
        ignorePerms: true,
        devices: previous.devices,
        versioning: { ...folder.versioning, type: '' },
      });
      await local.api('config', 'PUT', config);
      return id;
    },
    async resume() {
      const config = await readFile(join(state, 'config.xml'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      // Disconnected folders remain on disk. Only configured pairings need an engine.
      if (/<folder\s+(?:[^>]*\s)?id="rfile-[a-f0-9]{16}"/.test(config)) {
        await ready();
      }
    },
    async stop() {
      stopping = true;
      await closeInvitation().catch(() => {});
      const local = engine ?? (startup && (await startup.catch(() => undefined)));
      if (!local) return;
      await local.api('system/shutdown', 'POST').catch(() => local.child.kill());
      // The HTTP reply can arrive while Syncthing still has its database open.
      if (!(await Promise.race([local.closed, delay(8000, false, { ref: false })]))) {
        local.child.kill();
        await local.closed;
      }
    },
    async invite(paths = [], online = false) {
      if (stopping) throw Error('Sync is closing');
      const hosts = Object.values(networkInterfaces())
        .flat()
        .filter(
          entry => !entry.internal && entry.family === 'IPv4' && privateAddress(entry.address)
        )
        .map(entry => entry.address)
        .slice(0, 8);
      if (!online && !hosts.length) throw Error('No private LAN address');
      const local = await ready();
      const cert = online ? undefined : await readFile(join(state, 'https-cert.pem'));
      const key = online ? undefined : await readFile(join(state, 'https-key.pem'));
      const pin = cert ? new X509Certificate(cert).fingerprint256 : undefined;
      const token = randomBytes(32).toString('hex');
      const secret = online ? randomBytes(32) : undefined;
      let direct;
      let folderID = 'rfile-' + randomBytes(8).toString('hex');
      if (!Array.isArray(paths) || paths.length) {
        direct = await prepareDirect(paths);
        const match = await validateLocation(await local.api('config'), direct, root, state);
        if (match) folderID = match.id;
      }
      if (stopping) {
        throw Error('Sync is closing');
      }
      let expires = 0;
      let peer;
      // Reuse a live tunnel after pairing, but rotate the invitation secret and handler.
      const reuse = online && invitation?.paired && invitation.relay?.active ? invitation : null;
      if (reuse) {
        clearTimeout(reuse.timer);
        reuse.server.off('request', reuse.handler);
        reuse.server.closeAllConnections();
        invitation = undefined;
      } else await closeInvitation();
      const server =
        reuse?.server ??
        (online ? createHttpServer : createHttpsServer)({
          cert,
          key,
          requestTimeout: 8000,
          headersTimeout: 5000,
        });
      const handler = async (request, reply) => {
        try {
          if (online && request.method === 'GET' && request.url === '/ready') {
            reply.writeHead(204, { 'X-RFile-Pairing': '1', 'Cache-Control': 'no-store' }).end();
            return;
          }
          if (request.method !== 'POST' || request.url !== '/pair' || Date.now() >= expires) {
            reply.writeHead(404).end();
            return;
          }
          const packet = await readJson(request);
          if (invitation?.handler !== handler || Date.now() >= expires)
            throw Error('Expired invitation');
          const input = online ? openPairing(secret, 'rfile-request', packet.envelope) : packet;
          if (
            (online
              ? typeof input.nonce !== 'string' || !/^[a-f\d]{32}$/.test(input.nonce)
              : typeof input.token !== 'string' ||
                !/^[a-f\d]{64}$/.test(input.token) ||
                !timingSafeEqual(Buffer.from(input.token), Buffer.from(token))) ||
            typeof input.deviceID !== 'string' ||
            !deviceIdPattern.test(input.deviceID) ||
            (!online &&
              (!validPort(input.port) || !privateAddress(request.socket.remoteAddress))) ||
            input.deviceID === local.id ||
            (peer && peer !== input.deviceID)
          ) {
            reply.writeHead(403).end();
            return;
          }
          if (
            direct &&
            !(
              direct.wholeFolder ? ['preview', 'commit-folder'] : ['preview', 'compare', 'commit']
            ).includes(input.phase)
          )
            throw Error('Update required');
          let digests;
          if (input.phase === 'compare' && direct) {
            digests = [];
            for (const name of direct.names)
              digests.push(await fileDigest(join(direct.path, name)));
          }
          if (input.phase !== 'preview' && input.phase !== 'compare') {
            peer = input.deviceID;
            const transfer = addPeer(
              local,
              peer,
              folderID,
              online ? null : request.socket.remoteAddress,
              input.port,
              direct
            );
            if (invitation?.handler === handler) invitation.transfer = transfer;
            await transfer;
            if (invitation?.handler === handler) invitation.paired = true;
          }
          reply.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          const payload = {
            deviceID: local.id,
            folderID,
            port: local.port,
            names: direct?.names,
            wholeFolder: direct?.wholeFolder,
            digests,
          };
          reply.end(
            JSON.stringify(
              online
                ? { envelope: sealPairing(secret, 'rfile-reply:' + input.nonce, payload) }
                : payload
            )
          );
        } catch {
          reply.writeHead(400).end();
        }
      };
      server.on('request', handler);
      let port;
      let relay = reuse?.relay;
      try {
        port = reuse
          ? server.address().port
          : await listen(server, online ? '127.0.0.1' : '0.0.0.0');
        if (online && !reuse) {
          try {
            relay = await tunnel(port);
          } catch (error) {
            if (online !== 'auto' || !hosts.length || stopping) throw error;
            server.close();
            server.closeAllConnections();
            return this.invite(paths, false);
          }
        }
        if (stopping) throw Error('Sync is closing');
      } catch (error) {
        server.close();
        relay?.stop();

        throw error;
      }
      expires = Date.now() + invitationPeriod;
      invitation = {
        handler,
        server,
        relay,
        paired: false,
        timer: setTimeout(() => void closeInvitation().catch(() => {}), invitationPeriod),
      };
      if (online) return encodeRemoteInvitation(relay.endpoint, secret);
      return (
        'RFILE1.' + Buffer.from(JSON.stringify({ hosts, port, pin, token })).toString('base64url')
      );
    },
    async join(code, chooseDirectory, selected = []) {
      const online = typeof code === 'string' && code.trim().startsWith('RFILE2.');
      const local = await ready();
      const invite = online ? null : decodeInvitation(code);
      const redeem = phase =>
        online
          ? redeemRemoteInvitation(code, local.id, phase)
          : Promise.any(invite.hosts.map(host => redeemInvitation(host, invite, local, phase)));
      let direct, preview;
      if (chooseDirectory) {
        preview = await redeem('preview');
        selectionRules(preview.names);
        if (
          !folderIdPattern.test(preview.folderID) ||
          !deviceIdPattern.test(preview.deviceID) ||
          preview.deviceID === local.id
        )
          throw Error('Invalid invitation');
        const config = await local.api('config');
        const existing = config.folders.find(
          f =>
            f.id === preview.folderID &&
            f.markerName === (preview.wholeFolder ? '.stfolder' : '.stignore') &&
            f.devices.some(d => d.deviceID === preview.deviceID)
        );
        let path;
        let confirmed;
        if (selected.length) {
          const paths = await localSendPaths(selected);
          if (!paths.length) throw Error('Invalid selection');
          if (paths.length === 1 && (await lstat(paths[0])).isDirectory()) {
            path = paths[0];
          } else {
            if (preview.wholeFolder) throw Error('Different selection');
            const target = await prepareDirect(paths);
            if (selectionRules(target.names) !== selectionRules(preview.names))
              throw Error('Different selection');
            path = target.path;
            if (!existing) {
              const comparison = await redeem('compare');
              if (
                comparison.deviceID !== preview.deviceID ||
                comparison.folderID !== preview.folderID ||
                JSON.stringify(comparison.names) !== JSON.stringify(preview.names) ||
                comparison.digests?.length !== preview.names.length
              )
                throw Error('Destination exists');
              confirmed = new Map(preview.names.map((name, i) => [name, comparison.digests[i]]));
            }
          }
        } else path = existing?.path ?? (await chooseDirectory(preview.names));
        if (!path) return false;
        if (existing && relative(existing.path, path)) throw Error('Different selection');
        direct = {
          path,
          names: preview.names,
          receiving: true,
          confirmed,
          wholeFolder: preview.wholeFolder === true,
        };
        const match = await validateLocation(config, direct, root, state);
        if (match && match.id !== preview.folderID) throw Error('Different selection');
      }
      const peer = await redeem(direct?.wholeFolder ? 'commit-folder' : 'commit');
      if (
        peer.wholeFolder !== preview?.wholeFolder ||
        JSON.stringify(peer.names) !== JSON.stringify(preview?.names) ||
        (preview && (preview.deviceID !== peer.deviceID || preview.folderID !== peer.folderID))
      )
        throw Error('Selection mismatch');
      await addPeer(
        local,
        peer.deviceID,
        peer.folderID,
        online ? null : peer.host,
        peer.port,
        direct
      );
      return true;
    },
  };
}
