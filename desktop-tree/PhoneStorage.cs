using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Only the shared storage of the selected, authorized Android transport is accessible.
sealed class PhoneStorage {
    readonly string target;
    internal PhoneStorage(string serial) {
        if (!Regex.IsMatch(serial, @"\A[A-Za-z0-9][A-Za-z0-9._:-]{0,160}\z")) throw new ArgumentException();
        target = "-s " + serial + " ";
    }

    internal static string Adb(string args, int timeout = 12000, string code = null) {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        var start = new ProcessStartInfo(Path.Combine(dir,"adb.exe"),args) {
            WorkingDirectory=dir, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true,
            StandardOutputEncoding=Encoding.UTF8
        };
        using (var p = Process.Start(start)) {
            var output = p.StandardOutput.ReadToEndAsync();
            var error = p.StandardError.ReadToEndAsync();
            if (code != null) p.StandardInput.WriteLine(code);
            p.StandardInput.Close();
            if (!p.WaitForExit(timeout)) { p.Kill(); throw new TimeoutException(); }
            if (p.ExitCode != 0) throw new IOException(error.Result.Trim());
            return output.Result.TrimEnd('\n','\r');
        }
    }

    internal static bool ValidPart(string part) {
        return !String.IsNullOrWhiteSpace(part) && part.Length <= 240 &&
            part.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
            !Regex.IsMatch(part, @"[. ]$|^(con|nul|prn|aux|com[0-9]|lpt[0-9])(\.|$)",RegexOptions.IgnoreCase);
    }

    static void Validate(string rel) {
        if (rel.Split('/').Any(p => !ValidPart(p))) throw new InvalidDataException();
    }
    static string Remote(string rel) {
        Validate(rel);
        return "'/sdcard/" + rel.Replace("'","'\\''") + "'";
    }
    string Shell(string command, int timeout = 15000) {
        if (command.Contains("\"")) throw new InvalidDataException();
        return Adb(target+"shell \""+command+"\"",timeout);
    }

    internal string[] Items(string rel) {
        string path = rel.Length == 0 ? "/sdcard/" : Remote(rel)+"/";
        return Shell("ls -1p "+path).Split('\n').Select(s=>s.TrimEnd('\r'))
            .Where(s=>ValidPart(s.TrimEnd('/'))).OrderByDescending(s=>s.EndsWith("/"))
            .ThenBy(s=>s,StringComparer.OrdinalIgnoreCase).ToArray();
    }
    static string LocalDigest(string file) {
        using (var sha=SHA256.Create())
        using (var stream=File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    string RemoteDigest(string rel) {
        string hash=Shell("sha256sum "+Remote(rel),180000).Split(' ')[0];
        if (!Regex.IsMatch(hash, @"^[a-f0-9]{64}$")) throw new InvalidDataException();
        return hash;
    }
    internal string Upload(string source, string rel, string expected=null) {
        string final=Remote(rel);
        string temp=rel+".rfile-"+Guid.NewGuid().ToString("N");
        string tmp=Remote(temp);
        string digest=LocalDigest(source);
        if (rel.Contains("/")) Shell("mkdir -p "+Remote(rel.Substring(0,rel.LastIndexOf('/'))));
        try {
            Adb(target+"push \""+source+"\" \"/sdcard/"+temp+"\"",600000);
            string guard=expected==null ? "test ! -e "+final :
                "test $(sha256sum "+final+" | cut -c1-64) = "+expected;
            Shell("test $(sha256sum "+tmp+" | cut -c1-64) = "+digest+" && "+guard+
                " && mv "+(expected==null?"-n ":"")+tmp+" "+final+" && test ! -e "+tmp,240000);
            return digest;
        } catch {
            try { Shell("rm -f "+tmp); } catch (IOException) {}
            throw;
        }
    }

    internal string Download(string rel,string dest,string expected=null) {
        string digest=RemoteDigest(rel);
        Directory.CreateDirectory(Path.GetDirectoryName(dest));
        string tmp=dest+".rfile-"+Guid.NewGuid().ToString("N");
        try {
            Adb(target+"pull \"/sdcard/"+rel+"\" \""+tmp+"\"",600000);
            if (LocalDigest(tmp)!=digest) throw new InvalidDataException();
            if (expected==null) File.Move(tmp,dest);
            else {
                if (LocalDigest(dest)!=expected) throw new IOException();
                File.Replace(tmp,dest,null);
            }
            return digest;
        } finally { if (File.Exists(tmp)) File.Delete(tmp); }
    }

    string boundPair;
    readonly Dictionary<string,string> common = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string,string> checkedStamps = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
    static IEnumerable<string> LocalFiles(string dir) {
        foreach (string path in Directory.EnumerateFileSystemEntries(dir)) {
            var attrs=File.GetAttributes(path);
            if ((attrs&FileAttributes.ReparsePoint)!=0) throw new InvalidDataException();
            if (Path.GetFileName(path).StartsWith(".")) continue;
            if ((attrs&FileAttributes.Directory)==0) yield return path;
            else foreach (var file in LocalFiles(path)) yield return file;
        }
    }

    // Android can save several equal-length revisions in the same second.
    internal static Dictionary<string,string> ReadManifest(string manifest) {
        var files=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in manifest.Split(new[]{'\n'},StringSplitOptions.RemoveEmptyEntries)) {
            int split=row.IndexOf("\t./",StringComparison.Ordinal);
            if (split<1) throw new InvalidDataException();
            string key=row.Substring(split+3).TrimEnd('\r');
            if (key.Split('/').Any(n=>n.StartsWith("."))) continue;
            Validate(key);
            files.Add(key,row.Substring(0,split));
        }
        return files;
    }

    // A fresh baseline is required for each pair. Never infer deletion from absence.
    internal int Sync(string root,string remote,CancellationToken cancel) {
        cancel.ThrowIfCancellationRequested();
        root=Path.GetFullPath(root);
        if (Path.GetPathRoot(root)==root) throw new InvalidDataException();
        root=root.TrimEnd('\\');
        string pair=root+"\n"+remote;
        if (boundPair!=pair) { common.Clear(); checkedStamps.Clear(); boundPair=pair; }
        if ((File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)
            throw new InvalidDataException();
        var remoteFiles=ReadManifest(Shell("cd "+Remote(remote)+" && find . -type f -exec stat -c '%s %y %z\t%n' {} +",60000));
        var paths=new HashSet<string>(remoteFiles.Keys,StringComparer.OrdinalIgnoreCase);
        foreach (var file in LocalFiles(root)) {
            cancel.ThrowIfCancellationRequested();
            string key=file.Substring(root.Length+1).Replace('\\','/');
            Validate(key);
            paths.Add(key);
        }
        int conflicts=0;
        foreach (string key in paths) {
            cancel.ThrowIfCancellationRequested();
            string local=Path.Combine(root,key.Replace('/','\\')), rel=remote+"/"+key;
            var info=new FileInfo(local);
            string stamp, previous, basis;
            bool onPhone=remoteFiles.TryGetValue(key,out stamp);
            if (!onPhone || !info.Exists) {
                checkedStamps.Remove(key);
                common[key]=onPhone ? Download(rel,local) : Upload(local,rel);
                continue;
            }
            stamp+=":"+info.Length+":"+info.LastWriteTimeUtc.Ticks;
            if (checkedStamps.TryGetValue(key,out previous) && previous==stamp) continue;
            string a=LocalDigest(local), b=RemoteDigest(rel);
            if (a==b) {
                common[key]=a;
                checkedStamps[key]=stamp;
            } else if (!common.TryGetValue(key,out basis)) conflicts++;
            else if (a==basis) common[key]=Download(rel,local,a);
            else if (b==basis) common[key]=Upload(local,rel,b);
            else conflicts++;
        }
        return conflicts;
    }
}
