using System;
using System.IO;
using System.Linq;
using System.Threading;

class PhoneStorageTest {
    static void Check(bool ok,string message) {
        if(!ok)throw new Exception(message);
        Console.WriteLine("OK "+message);
    }
    static void Main(string[] args) {
        Check(!PhoneStorage.ValidPart("..") && !PhoneStorage.ValidPart("C:") && !PhoneStorage.ValidPart("con.txt")
            && PhoneStorage.ValidPart("Tân's data"),"path safety");
        Check(PhoneStorage.ReadManifest("").Count==0,"no devices or files");
        string row="6 2026-12-28 23:52:15.092561973 -0500 2026-12-28 23:52:15.092561973 -0500\t./a b.txt";
        var first=PhoneStorage.ReadManifest(row+"\n1\t./sub/.git/hidden");
        Check(first.Count==1 && first["a b.txt"]!=PhoneStorage.ReadManifest(row.Replace("092561973","092681973"))["a b.txt"],
            "subsecond changes and hidden names");
        try { PhoneStorage.ReadManifest("broken"); throw new Exception("invalid manifest"); }
        catch(InvalidDataException) { Console.WriteLine("OK invalid manifest rejected"); }
        if(args.Length==0)return;
        string leaf="RfileSync-"+Guid.NewGuid().ToString("N").Substring(0,10);
        string local=Path.Combine(Path.GetTempPath(),leaf), remote="Download/"+leaf;
        Console.WriteLine(local+" <-> "+remote);
        Directory.CreateDirectory(local);
        var phone=new PhoneStorage(args[0]);
        string prefix="-s "+args[0]+" shell ";
        string win=Path.Combine(local,"pc.txt"), redmi=Path.Combine(local,"redmi.txt");
        var token=CancellationToken.None;
        File.WriteAllText(win,"one");
        PhoneStorage.Adb(prefix+"\"mkdir /sdcard/"+remote+" && echo phone > /sdcard/"+remote+"/redmi.txt\"");
        Check(phone.Items(remote).Contains("redmi.txt"),"list");
        Check(phone.Sync(local,remote,token)==0 && File.ReadAllText(redmi).Trim()=="phone" &&
            PhoneStorage.Adb(prefix+"cat /sdcard/"+remote+"/pc.txt")=="one","initial bidirectional");
        File.WriteAllText(win,"edited");
        PhoneStorage.Adb(prefix+"\"echo modified > /sdcard/"+remote+"/redmi.txt\"");
        Check(phone.Sync(local,remote,token)==0 && File.ReadAllText(redmi).Trim()=="modified" &&
            PhoneStorage.Adb(prefix+"cat /sdcard/"+remote+"/pc.txt")=="edited","edits both ways");
        Directory.CreateDirectory(Path.Combine(local,"Tân's data"));
        File.WriteAllText(Path.Combine(local,"Tân's data","tệp có dấu.txt"),"check");
        Check(phone.Sync(local,remote,token)==0 && phone.Items(remote+"/Tân's data").Contains("tệp có dấu.txt"),"nested Unicode");
        Check(phone.Sync(local+"\\",remote,token)==0,"unchanged pair with trailing separator");
        File.Delete(redmi);
        Check(phone.Sync(local,remote,token)==0 && File.ReadAllText(redmi).Trim()=="modified","missing copy restored");
        bool blocked=false;
        try { phone.Upload(redmi,remote+"/pc.txt"); } catch(IOException) { blocked=true; }
        Check(blocked && PhoneStorage.Adb(prefix+"cat /sdcard/"+remote+"/pc.txt")=="edited","no overwrite on upload");
        blocked=false;
        try { phone.Download(remote+"/redmi.txt",win); } catch(IOException) { blocked=true; }
        Check(blocked && File.ReadAllText(win)=="edited","no overwrite on download");
        try { phone.Sync(local,remote,new CancellationToken(true)); throw new Exception("not cancelled"); }
        catch(OperationCanceledException) { Console.WriteLine("OK cancelled"); }
        File.WriteAllText(win,"local change");
        PhoneStorage.Adb(prefix+"\"echo other > /sdcard/"+remote+"/pc.txt\"");
        Check(phone.Sync(local,remote,token)==1 && File.ReadAllText(win)=="local change" &&
            PhoneStorage.Adb(prefix+"cat /sdcard/"+remote+"/pc.txt")=="other","conflict protected");
        Console.WriteLine("PASS");
    }
}
