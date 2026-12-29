using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

sealed partial class PhonePane {
    readonly Dictionary<string,string> ui = new System.Web.Script.Serialization.JavaScriptSerializer()
        .Deserialize<Dictionary<string,string>>(Env("LABELS"));
    readonly Label message = new Label {Dock=DockStyle.Bottom, Height=34, AutoEllipsis=true, Padding=new Padding(8), BackColor=SystemColors.ControlLight};
    readonly ListView items = new ListView {Dock=DockStyle.Fill,View=View.Details,FullRowSelect=true, HideSelection=false, AllowDrop=true};
    PhoneStorage storage;
    string current="";
    CancellationTokenSource syncing;
    bool busy;
    ToolStripItem syncButton;
    ToolStrip tools;

    void ShowStorage() {
        if(tools!=null)return;
        for(int i=1;i<5;i++)bar.Items[i].Visible=false;
        if(browser!=null){browser.Destroy();browser=null;}
        files.Controls.Add(items);
        items.Columns.Add("/sdcard/",Math.Max(200,files.Width-26));
        items.Resize+=(s,e)=>items.Columns[0].Width=Math.Max(140,items.Width-26);
        items.DoubleClick+=async(s,e)=>{
            if(items.SelectedItems.Count!=1 || busy || syncing!=null)return;
            var entry=items.SelectedItems[0];
            if(entry.Tag!=null)await LoadDirectory(current+entry.Tag+"/");
            else await SaveFiles();
        };
        items.DragEnter+=(s,e)=>{
            if(!busy && syncing==null && e.Data.GetDataPresent(DataFormats.FileDrop))e.Effect=DragDropEffects.Copy;
        };
        items.DragDrop+=async(s,e)=>{
            var paths=e.Data.GetData(DataFormats.FileDrop) as string[];
            if(paths!=null && paths.All(File.Exists))await SendFiles(paths);
        };
        tools=new PhoneToolbar {Dock=DockStyle.Top,GripStyle=ToolStripGripStyle.Hidden};
        tools.Items.Add("↑",null,async(s,e)=>{
            if(current.Length>0)await LoadDirectory(current.Substring(0,current.TrimEnd('/').LastIndexOf('/')+1));
        });
        tools.Items.Add("↻",null,async(s,e)=>await LoadDirectory(current));
        tools.Items.Add("↑ "+ui["upload"],null,async(s,e)=>{
            using(var dialog=new OpenFileDialog{Multiselect=true}) {
                if(dialog.ShowDialog(this)==DialogResult.OK)await SendFiles(dialog.FileNames);
            }
        });
        tools.Items.Add("↓ "+ui["download"],null,async(s,e)=>await SaveFiles());
        syncButton=tools.Items.Add("⇄ "+ui["sync"],null,async(s,e)=>await ToggleSync());
        syncButton.Enabled=false;
        files.Controls.Add(tools);
        files.Controls.Add(message);
        LoadRoot();
    }

    async void LoadRoot() { await LoadDirectory(""); }

    async Task LoadDirectory(string path) {
        if(busy || syncing!=null)return;
        busy=true;
        tools.Enabled=false;
        message.Text=ui["loading"];
        try {
            string[] rows=await Task.Run(()=>storage.Items(path.TrimEnd('/')));
            if(IsDisposed)return;
            current=path;
            syncButton.Enabled=current.Length>0;
            items.Columns[0].Text="/sdcard/"+path;
            DisplayItems(rows);
            message.Text="/sdcard/"+current;
        } catch { if(!IsDisposed)message.Text=ui["error"]+" · "+path; }
        finally {busy=false;if(!IsDisposed)tools.Enabled=true;}
    }

    void DisplayItems(string[] rows) {
        items.BeginUpdate();
        try {
            items.Items.Clear();
            foreach(var row in rows) {
                bool folder=row.EndsWith("/");
                string name=row.TrimEnd('/');
                items.Items.Add(new ListViewItem((folder?"▸  ":"    ")+name) {
                    Tag=folder?name:null, Name=name, ForeColor=folder?SystemColors.HotTrack:SystemColors.WindowText
                });
            }
        } finally {items.EndUpdate();}
    }

    async Task SendFiles(string[] sources) {
        if(busy || syncing!=null)return;
        busy=true;
        tools.Enabled=false;
        try {
            foreach(string src in sources) {
                if(IsDisposed)return;
                message.Text="↑ "+Path.GetFileName(src);
                await Task.Run(()=>storage.Upload(src,current+Path.GetFileName(src)));
            }
        } catch {if(!IsDisposed)message.Text=ui["error"]+" · "+message.Text;return;}
        finally {busy=false;if(!IsDisposed)tools.Enabled=true;}
        if(!IsDisposed)await LoadDirectory(current);
    }

    async Task SaveFiles() {
        if(busy || syncing!=null)return;
        string[] names=items.SelectedItems.Cast<ListViewItem>().Where(i=>i.Tag==null).Select(i=>i.Name).ToArray();
        if(names.Length==0)return;
        using(var dialog=new FolderBrowserDialog()) {
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            busy=true;
            tools.Enabled=false;
            try {
                foreach(string name in names) {
                    if(IsDisposed)return;
                    message.Text="↓ "+name;
                    await Task.Run(()=>storage.Download(current+name,Path.Combine(dialog.SelectedPath,name)));
                }
                if(!IsDisposed)message.Text="✓ "+dialog.SelectedPath;
            } catch { if(!IsDisposed)message.Text=ui["error"]+" · "+message.Text; }
            finally {busy=false;if(!IsDisposed)tools.Enabled=true;}
        }
    }

    async Task ToggleSync() {
        if(syncing!=null){syncing.Cancel();return;}
        if(busy || current.Length==0)return;
        string root;
        using(var dialog=new FolderBrowserDialog{Description=ui["sync"]+" · /sdcard/"+current}) {
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            root=dialog.SelectedPath;
        }
        string folder=current.TrimEnd('/');
        string pair=root+" ⇄ /sdcard/"+folder;
        if(MessageBox.Show(this,pair+"\n\n"+ui["syncHelp"],ui["sync"],MessageBoxButtons.OKCancel,
            MessageBoxIcon.Information, MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
        syncing=new CancellationTokenSource();
        var token=syncing.Token;
        syncButton.Text="■ "+ui["stop"];
        foreach(ToolStripItem item in tools.Items)item.Enabled=item==syncButton;
        items.Enabled=false;
        var session=new PhoneStorage(activeSerial);
        try {
            message.Text=ui["loading"]+" · "+pair;
            while(!token.IsCancellationRequested) {
                int conflicts=await Task.Run(()=>session.Sync(root,folder,token),token);
                if(IsDisposed || token.IsCancellationRequested)return;
                var rows=await Task.Run(()=>session.Items(folder),token);
                if(IsDisposed || token.IsCancellationRequested)return;
                if(!rows.SequenceEqual(items.Items.Cast<ListViewItem>().Select(i=>i.Name+(i.Tag==null?"":"/"))))
                    DisplayItems(rows);
                message.Text=conflicts==0?"✓ "+pair:ui["conflict"]+" ("+conflicts+")";
                if(conflicts>0)break;
                await Task.Delay(4000,token);
            }
        } catch(OperationCanceledException) {if(!IsDisposed)message.Text=pair;}
        catch {if(!IsDisposed)message.Text=ui["error"]+" · "+pair;}
        finally {
            syncing.Dispose();
            syncing=null;
            if(!IsDisposed) {
                syncButton.Text="⇄ "+ui["sync"];
                foreach(ToolStripItem item in tools.Items)item.Enabled=true;
                items.Enabled=true;
            }
        }
    }
}
