package io.kairos.ide;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.ide.impl.OpenProjectTask;
import com.intellij.ide.plugins.PluginManagerCore;
import com.intellij.ide.trustedProjects.TrustedProjects;
import com.intellij.openapi.actionSystem.*;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.extensions.PluginId;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.OpenFileDescriptor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ex.ProjectManagerEx;
import com.intellij.openapi.ui.TestDialogManager;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.testFramework.common.TestApplicationKt;
import com.intellij.testFramework.common.TestEnvironmentKt;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Supplier;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.TimeUnit;
import javax.swing.JTextArea;

/** Test equipment, compiled separately. Does not link the plugin's classes. */
public final class PlatformCheck {
    private static void check(boolean value, String why) {
        if (!value) throw new AssertionError(why);
    }

    private static <T> T ui(Supplier<T> query) {
        var value = new AtomicReference<T>();
        ApplicationManager.getApplication().invokeAndWait(() -> { value.set(query.get()); });
        return value.get();
    }

    private static void act(Project project, Editor editor, String id) {
        var action = ActionManager.getInstance().getAction(id);
        check(action != null,"missing plugin action");
        DataContext context = dataId -> {
            if (CommonDataKeys.PROJECT.is(dataId)) return project;
            if (CommonDataKeys.EDITOR.is(dataId)) return editor;
            return null;
        };
        action.actionPerformed(AnActionEvent.createFromAnAction(action,null,"KairosCheck",context));
    }

    private static String header(Editor editor) {
        return ui(() -> {
            var component = editor.getHeaderComponent();
            if (!(component instanceof JTextArea text) || !"Kairos.CallEvidence".equals(text.getName())) return "";
            check(!text.isEditable(),"must be read only");
            return text.getText();
        });
    }

    private static String waitFor(Editor editor, String marker) throws InterruptedException {
        long expiry = System.nanoTime()+TimeUnit.SECONDS.toNanos(23);
        do {
            String value = header(editor);
            if (value.contains(marker)) return value;
            if (value.contains("Local check failed")) throw new AssertionError("host failure");
            Thread.sleep(30);
        } while (System.nanoTime() < expiry);
        throw new AssertionError("Missing expected evidence panel");
    }

    private static void hiddenFor(Editor editor, int ms) throws InterruptedException {
        long end=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms);
        do {
            check(header(editor).isEmpty(),"stale evidence returned");
            Thread.sleep(30);
        } while (System.nanoTime()<end);
    }

    private static void select(Editor editor, String call, boolean right) {
        int start=editor.getDocument().getText().indexOf(call);
        check(start>=0,"missing test call");
        int end=start+call.length();
        editor.getSelectionModel().removeSelection();
        editor.getCaretModel().moveToOffset(right?end:start);
        editor.getSelectionModel().setSelection(right?start:end,right?end:start);
        check(call.equals(editor.getSelectionModel().getSelectedText()),"not an exact selection");
        check(editor.getCaretModel().getOffset()==(right?end:start),"wrong selection direction");
    }

    private static void remember(Project project, Editor editor, String key, Runnable duringDialog) {
        var opened=new AtomicReference<String>();
        var input=TestDialogManager.setTestInputDialog(prompt->{
            opened.set(prompt);
            duringDialog.run();
            return "symbol:selection.py#"+key;
        });
        var notice=TestDialogManager.setTestDialog(message->Messages.OK);
        try { act(project,editor,"Kairos.Remember"); }
        finally {
            TestDialogManager.setTestInputDialog(input);
            TestDialogManager.setTestDialog(notice);
        }
        check(opened.get()!=null && opened.get().contains("under "+key+"."),
                "Remember must infer the selected call with no marker: "+key);
    }

    private static void selectionChecks(Project project,Editor editor,Path root,JsonArray passed) throws Exception {
        Files.writeString(root.resolve("selection.py"),
            "def forward(item): pass\ndef reverse(item): pass\ndef drift(item): pass\ndef touched(item): pass\n");
        var files=FileDocumentManager.getInstance();
        var doc=editor.getDocument();
        ui(()->{
            WriteCommandAction.runWriteCommandAction(project,(Runnable)()->doc.setText(
                    "forward(value)\nreverse(value)\ndrift(one)\ndrift(two)\ntouched(value)\n"));
            files.saveDocument(doc);
            select(editor,"forward(value)",true);
            remember(project,editor,"forward",()->{});
            return null;
        });
        check(waitFor(editor,"Kairos · forward").contains("forward(value)"),"rightward selection not stored");
        passed.add("remember-rightward-exact-selection");
        ui(()->{editor.getSelectionModel().removeSelection();return null;});
        hiddenFor(editor,500);
        // Re-select without a caret event. The plugin must re-evaluate the selection.
        ui(()->{editor.getSelectionModel().setSelection(0,"forward(value)".length());return null;});
        waitFor(editor,"Kairos · forward");
        passed.add("selection-only-clear-and-restore");
        ui(()->{
            select(editor,"reverse(value)",false);
            remember(project,editor,"reverse",()->{});
            return null;
        });
        check(waitFor(editor,"Kairos · reverse").contains("reverse(value)"),"leftward selection not stored");
        passed.add("remember-leftward-exact-selection");
        ui(()->{
            select(editor,"drift(one)",true);
            remember(project,editor,"drift",()->select(editor,"drift(two)",true));
            return null;
        });
        hiddenFor(editor,650);
        ui(()->{act(project,editor,"Kairos.Refresh");return null;});
        hiddenFor(editor,500);
        passed.add("same-key-selection-change-cancels-remember");
        ui(()->{
            select(editor,"touched(value)",true);
            remember(project,editor,"touched",()->{
                WriteCommandAction.runWriteCommandAction(project,
                        (Runnable)()->doc.insertString(doc.getTextLength(),"# updated while dialog open\n"));
                files.saveDocument(doc);
            });
            return null;
        });
        hiddenFor(editor,650);
        ui(()->{act(project,editor,"Kairos.Refresh");return null;});
        hiddenFor(editor,500);
        passed.add("document-stamp-change-cancels-remember");
    }

    /** Real document edits and VFS events on the synthetic workspace only. */
    private static JsonArray guards(Project project,Editor editor,Path root) throws Exception {
        var passed=new JsonArray();
        var files=FileDocumentManager.getInstance();
        var disk=LocalFileSystem.getInstance().refreshAndFindFileByNioFile(root.resolve("policy.py"));
        check(disk!=null,"missing policy");
        disk.refresh(false,false);
        var policy=ui(()->files.getDocument(disk));
        check(policy!=null,"missing source document");
        String before=Files.readString(root.resolve("policy.py"));
        ui(()->{
            WriteCommandAction.runWriteCommandAction(project,
                    (Runnable)()->policy.setText(before.replace("capacity","quotaLimit")));
            check(files.isDocumentUnsaved(policy),"source must be pending");
            return null;
        });
        hiddenFor(editor,480);
        check(Files.readString(root.resolve("policy.py")).equals(before),"dirty source written");
        passed.add("unsaved-source-hidden");
        ui(()->{files.saveDocument(policy);return null;});
        String newHeader=waitFor(editor,"Current: api(value, quotaLimit)");
        check(!newHeader.contains("limit=cap"),"old claim survived source save");
        passed.add("automatic-evidence-on-save");
        ui(()->{
            WriteCommandAction.runWriteCommandAction(project,(Runnable)()->editor.getDocument()
                .setText("quota(value)\nunknown(value)\n"));
            check(files.isDocumentUnsaved(editor.getDocument()),"consumer must be pending");
            return null;
        });
        hiddenFor(editor,450);
        passed.add("unsaved-consumer-hidden");
        ui(()->{
            editor.getCaretModel().moveToOffset(2);
            files.saveDocument(editor.getDocument());
            return null;
        });
        waitFor(editor,"Current: api(value, quotaLimit)");
        passed.add("caret-without-marker");
        ui(()->{
            editor.getCaretModel().moveToOffset(14);
            editor.getCaretModel().moveToOffset(3);
            editor.getCaretModel().moveToOffset(14);
            return null;
        });
        hiddenFor(editor,700);
        passed.add("rapid-caret-change");
        ui(()->{editor.getCaretModel().moveToOffset(3);return null;});
        waitFor(editor,"Current: api(value, quotaLimit)");
        ui(()->{
            WriteCommandAction.runWriteCommandAction(project,(Runnable)()->{
                try { disk.rename(PlatformCheck.class,"relocated.py"); }
                catch (java.io.IOException e) { throw new IllegalStateException("rename failed"); }
            });
            return null;
        });
        String renamed=waitFor(editor,"Current evidence unavailable");
        check(!renamed.contains("Current:") && !renamed.contains("limit=cap"),"stale signature after rename");
        passed.add("renamed-source-hidden");
        ui(()->{
            var old=TestDialogManager.setTestDialog(message->Messages.YES);
            try {act(project,editor,"Kairos.Retire");}
            finally {TestDialogManager.setTestDialog(old);}
            return null;
        });
        hiddenFor(editor,750);
        ui(()->{act(project,editor,"Kairos.Refresh");return null;});
        hiddenFor(editor,750);
        passed.add("retired-record-not-delivered");
        selectionChecks(project,editor,root,passed);
        return passed;
    }

    private static JsonObject probe(Path projectRoot, JsonObject spec, boolean seed, Path exchange) throws Exception {
        var pm = ProjectManagerEx.getInstanceEx();
        Project project = pm.openProject(projectRoot,seed?OpenProjectTask.build().asNewProject():OpenProjectTask.build());
        check(project!=null,"workspace open");
        try {
            var target = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(projectRoot.resolve("adapter.py"));
            check(target!=null,"workspace adapter");
            target.refresh(false,false);
            String expectedSource=Files.readString(projectRoot.resolve("adapter.py"));
            check(TrustedProjects.isProjectTrusted(project),"trusted test project");
            String key = spec.get("key").getAsString();
            long start = System.nanoTime();
            var editor = ui(() -> {
                Editor active = FileEditorManager.getInstance(project).openTextEditor(new OpenFileDescriptor(project,target),true);
                check(active != null && active == FileEditorManager.getInstance(project).getSelectedTextEditor(),"editor selection");
                check(active.getDocument().getText().equals(expectedSource),"stale VFS document");
                return active;
            });
            if (seed) {
                String example = spec.get("example").getAsString();
                ui(() -> {
                    var text = editor.getDocument().getText();
                    int offset = text.indexOf(example);
                    check(offset>=0,"missing example");
                    editor.getSelectionModel().setSelection(offset,offset+example.length());
                    var old=TestDialogManager.setTestInputDialog(prompt->spec.get("sourceId").getAsString());
                    try {act(project,editor,"Kairos.Remember");}
                    finally { TestDialogManager.setTestInputDialog(old); }
                    return null;
                });
            }
            // No delivery commands are invoked in the second session.
            String shown = waitFor(editor,"Kairos · "+key);
            double delay = (System.nanoTime()-start)/1e6;
            var outcome = new JsonObject();
            outcome.addProperty("key",key);
            outcome.addProperty("editor",editor.getClass().getName());
            outcome.addProperty("elapsedMs",Math.round(delay*100)/100.0);
            outcome.addProperty("header",shown);
            outcome.addProperty("selected",ui(()->FileEditorManager.getInstance(project).getSelectedTextEditor()==editor));
            if (seed) check(shown.contains(spec.get("example").getAsString()),"seed did not appear");
            if (!seed && spec.has("guardTests") && key.equals("quota") && exchange==null) {
                outcome.add("guardChecks",guards(project,editor,projectRoot));
            }
            if (!seed && exchange != null && !"fixture/local".equals(spec.get("repo").getAsString())) {
                long began=System.nanoTime();
                String answer=TrialExchange.receive(project,editor,projectRoot,spec,shown,exchange);
                outcome.addProperty("response",answer);
                outcome.addProperty("exchangeMs",Math.round((System.nanoTime()-began)/1e4)/100.0);
            }
            ui(()->{ FileEditorManager.getInstance(project).closeFile(target);return null; });
            return outcome;
        } finally {
            ui(()->pm.forceCloseProject(project));
        }
    }

    public static void main(String[] args) {
        try {
            TestEnvironmentKt.initializeTestEnvironment();
            TestApplicationKt.loadApp();
            var app=ApplicationManager.getApplication();
            var plugin=PluginManagerCore.getPlugin(PluginId.getId("io.kairos.callEvidence"));
            check(plugin!=null && plugin.isEnabled(),"descriptor was not loaded");
            JsonObject report=new JsonObject();
            report.addProperty("application",app.getClass().getName());
            report.addProperty("headless",app.isHeadlessEnvironment());
            report.addProperty("unitTestMode",app.isUnitTestMode());
            report.addProperty("pluginId",plugin.getPluginId().getIdString());
            report.addProperty("pluginVersion",plugin.getVersion());
            report.addProperty("pid",ProcessHandle.current().pid());
            var results=new JsonArray();
            var inputs=JsonParser.parseString(Files.readString(Path.of(args[0]))).getAsJsonArray();
            for (var element:inputs) {
                var entry=element.getAsJsonObject();
                var key=entry.get("key").getAsString();
                System.out.println("KAIROS CASE "+key);
                results.add(probe(Path.of(args[1]).resolve(key),entry,args[2].equals("remember"),
                                   args.length>4?Path.of(args[4]):null));
                System.out.println("KAIROS PASS "+key);
            }
            report.add("observations",results);
            app.invokeAndWait(TestApplicationKt::disposeTestApplication);
            Files.writeString(Path.of(args[3]),new Gson().toJson(report));
            System.out.println("KAIROS DISPOSED");
            System.exit(0);
        } catch (Throwable failure) {
            failure.printStackTrace();
            System.exit(1);
        }
    }
}
