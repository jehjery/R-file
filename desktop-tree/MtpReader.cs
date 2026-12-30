using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Web.Script.Serialization;

// Reuse only the selected storage handle. Always enumerate its current contents.
static class MtpReader {
    // Use IDispatch directly to avoid loading the C# runtime compiler for each reader.
    static object Shell(object target, string member, params object[] args) {
        return target.GetType().InvokeMember(member, BindingFlags.GetProperty | BindingFlags.InvokeMethod,
            null, target, args);
    }

    static object volume;
    static string deviceId, volumeName;

    static object Device(object shell, string device) {
        foreach (object item in (IEnumerable)Shell(Shell(shell, "NameSpace", 17), "Items")) {
            string id = (string)Shell(item, "Path");
            if (id == device && id.StartsWith("::", StringComparison.Ordinal) &&
                id.IndexOf("usb#", StringComparison.OrdinalIgnoreCase) >= 0 && (bool)Shell(item, "IsFolder")) {
                return Shell(item, "GetFolder");
            }
        }
        throw new IOException();
    }

    static object Folder(object shell, string[] path, int depth) {
        bool reuse = depth >= 2 && deviceId == path[0] && volumeName == path[1] && volume != null;
        object folder = reuse ? volume : Device(shell, path[0]);
        for (int i = reuse ? 2 : 1; i < depth; i++) {
            object next = null;
            foreach (object child in (IEnumerable)Shell(folder, "Items")) {
                if ((string)Shell(child, "Name") == path[i] && (bool)Shell(child, "IsFolder")) {
                    next = Shell(child, "GetFolder");
                    break;
                }
            }
            if (next == null) throw new IOException();
            folder = next;
            if (i == 1) {
                volume = next;
                deviceId = path[0];
                volumeName = path[1];
            }
        }
        return folder;
    }

    static object Read(object shell, string[] path) {
        object folder = Folder(shell, path, path.Length);
        var rows = new List<object>();
        foreach (object item in (IEnumerable)Shell(folder, "Items")) {
            string name = (string)Shell(item, "Name");
            bool dir = (bool)Shell(item, "IsFolder");
            object size = Shell(item, "ExtendedProperty", "System.Size");
            DateTime date = (DateTime)Shell(item, "ModifyDate");
            long? time = date.Year < 1970 ? (long?)null : new DateTimeOffset(date).ToUnixTimeMilliseconds();
            rows.Add(new { name, dir, size, time });
        }
        return rows;
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IStream stream);
    }
    [DllImport("shell32.dll", PreserveSig=false)]
    static extern void SHGetIDListFromObject([MarshalAs(UnmanagedType.IUnknown)] object item, out IntPtr pidl);
    [DllImport("shell32.dll", PreserveSig=false)]
    static extern void SHCreateItemFromIDList(IntPtr pidl, ref Guid iid, out IShellItem item);

    sealed class Request {
        public string[] path { get; set; }
        public long offset { get; set; }
        public int count { get; set; }
    }

    // Keep at most one read-only Shell stream per worker for sequential HTTP ranges.
    static IStream stream;
    static string current;
    static long size, position;
    static void CloseFile() {
        if (stream != null) Marshal.ReleaseComObject(stream);
        stream = null;
        current = null;
    }
    static object Preview(object shell, Request request) {
        string[] path = request.path;
        if (path.Length < 3 || request.offset < 0 || request.count < 0 || request.count > 196608)
            throw new InvalidDataException();
        string key = String.Join("\0", path);
        if (request.count == 0 || current != key) {
            CloseFile();
            object folder = Folder(shell, path, path.Length - 1);
            foreach (object file in (IEnumerable)Shell(folder, "Items")) {
                if ((string)Shell(file, "Name") != path[path.Length - 1] || (bool)Shell(file, "IsFolder")) continue;
                object length = Shell(file, "ExtendedProperty", "System.Size");
                if (length == null) throw new IOException();
                size = Convert.ToInt64(length);
                if (size == 0) return new object[] { size };
                IntPtr pidl;
                SHGetIDListFromObject(file, out pidl);
                IShellItem item;
                var iid = typeof(IShellItem).GUID;
                try { SHCreateItemFromIDList(pidl, ref iid, out item); }
                finally { Marshal.FreeCoTaskMem(pidl); }
                var handler = new Guid("1CEBB3AB-7C10-499A-A417-92CA16C4CB83"); // BHID_Stream
                var streamID = typeof(IStream).GUID;
                item.BindToHandler(IntPtr.Zero, ref handler, ref streamID, out stream);
                current = key;
                position = 0;
                break;
            }
            if (stream == null) throw new FileNotFoundException();
        }
        if (request.count == 0) return new object[] { size };
        if (request.offset >= size) throw new EndOfStreamException();
        var data = new byte[Math.Min(request.count, size - request.offset)];
        IntPtr result = Marshal.AllocHGlobal(8);
        try {
            if (position != request.offset) {
                stream.Seek(request.offset, 0, result);
                if (Marshal.ReadInt64(result) != request.offset) throw new IOException();
            }
            stream.Read(data, data.Length, result);
            int read = Marshal.ReadInt32(result);
            if (read <= 0 || read > data.Length) throw new IOException();
            position = request.offset + read;
            return new object[] { size, Convert.ToBase64String(data, 0, read) };
        } finally { Marshal.FreeHGlobal(result); }
    }

    [STAThread] static void Main() {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var json = new JavaScriptSerializer { MaxJsonLength = 8388608 };
        var shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        string line;
        while ((line = Console.ReadLine()) != null) {
            string response;
            try {
                if (line.StartsWith("{", StringComparison.Ordinal)) {
                    response = json.Serialize(Preview(shell, json.Deserialize<Request>(line)));
                } else {
                    CloseFile();
                    response = json.Serialize(Read(shell, json.Deserialize<string[]>(line)));
                }
            } catch (Exception) {
                CloseFile();
                response = "null";
            }
            Console.WriteLine(response);
        }
        CloseFile();
    }
}
