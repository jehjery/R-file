using System;
using System.Text;
using System.IO;
using System.Threading;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Diagnostics;
using System.Collections.Generic;
class Picker {
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h,int cmd);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint id);
 [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
 delegate bool EnumProc(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p,IntPtr l);
 static string Text(IntPtr h,bool cls=false){var b=new StringBuilder(512);if(cls)GetClassName(h,b,512);else GetWindowText(h,b,512);return b.ToString();}
 static bool IsOpen(IntPtr h){
 if(Text(h,true)!="#32770"||!IsWindowVisible(h))return false;
 string title=Text(h).Trim().ToLowerInvariant();
 if(!new[]{"open","mở","chọn tệp","chọn tập tin","file upload","select file","choose file","choose file to upload","select files","open file","mở tệp","tải tệp lên"}.ContainsString(title))return false;
 return GetDlgItem(h,1)!=IntPtr.Zero;
 }
 static ValuePattern Field(IntPtr h){
 var root=AutomationElement.FromHandle(h);
 var host=root.FindFirst(TreeScope.Descendants,new OrCondition(new PropertyCondition(AutomationElement.AutomationIdProperty,"FileNameControlHost"),new PropertyCondition(AutomationElement.AutomationIdProperty,"1148")));
 if(host==null)return null;
 var edit=host.FindFirst(TreeScope.Subtree,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit));
 object vp;
 if(edit!=null&&edit.TryGetCurrentPattern(ValuePattern.Pattern,out vp))return (ValuePattern)vp;
 return null;
 }
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);static void Raise(IntPtr h){if(IsIconic(h))ShowWindowAsync(h,9);if(!SetForegroundWindow(h)){SetWindowPos(h,new IntPtr(-1),0,0,0,0,3);SetWindowPos(h,new IntPtr(-2),0,0,0,0,3);}}
 static void ShowTree(){
 EnumWindows(delegate(IntPtr h,IntPtr l){
 if(IsWindowVisible(h)&&Text(h,true)=="Chrome_WidgetWin_1"&&(Text(h).EndsWith(" - R-file")||Text(h).EndsWith(" - R-File")||Text(h).EndsWith(" - RClone Browser")||Text(h)=="RClone Manager")){
 uint pid;GetWindowThreadProcessId(h,out pid);
 try{if(Process.GetProcessById((int)pid).ProcessName=="RCloneTree"){Raise(h);return false;}}catch{}
 }return true;},IntPtr.Zero);
 }
 static readonly ConcurrentQueue<string> commands=new ConcurrentQueue<string>();
 static void Main(){
 var read=new Thread(delegate(){string line;while((line=Console.ReadLine())!=null)commands.Enqueue(line);Environment.Exit(0);});read.IsBackground=true;read.Start();
 var seen=new HashSet<IntPtr>();IntPtr target=IntPtr.Zero;uint owner=0;string id="";
 for(;;Thread.Sleep(250)){
 try{
 seen.RemoveWhere(h=>!IsWindow(h)||!IsWindowVisible(h));
 if(target!=IntPtr.Zero&&!seen.Contains(target)){Console.WriteLine("cancel "+id);target=IntPtr.Zero;id="";}
 string cmd;
 while(commands.TryDequeue(out cmd)){
 var a=cmd.Split(' ');if(a.Length<2||a[1]!=id||target==IntPtr.Zero)continue;
 if(a[0]=="show"){ShowTree();continue;}
 uint pid;GetWindowThreadProcessId(target,out pid);
 if(pid==owner&&IsOpen(target)){
 if(a[0]=="select"&&a.Length==3){
 var path=Encoding.UTF8.GetString(Convert.FromBase64String(a[2]));
 if(path.Length>3&&path[1]==':'&&path[2]=='\\'&&File.Exists(path)){
 var f=Field(target);if(f!=null&&!f.Current.IsReadOnly){f.SetValue(path);Console.WriteLine("filled "+id);}
 }}
 Raise(target);
 }
 target=IntPtr.Zero;id="";
 }
 var hWnd=GetForegroundWindow();
 if(target!=IntPtr.Zero||hWnd==IntPtr.Zero||seen.Contains(hWnd)||!IsOpen(hWnd))continue;
 var field=Field(hWnd);if(field==null||field.Current.IsReadOnly)continue;
 GetWindowThreadProcessId(hWnd,out owner);
 var app=Process.GetProcessById((int)owner).ProcessName;
 seen.Add(hWnd);target=hWnd;id=Guid.NewGuid().ToString("N");
 Console.WriteLine("open "+id+" "+app);
 }catch(Exception){ }
 }
 }
}
static class Words{public static bool ContainsString(this string[] a,string v){return Array.IndexOf(a,v)>=0;}}
