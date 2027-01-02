package io.kairos.ide;

import com.google.gson.JsonObject;
import com.intellij.ide.trustedProjects.TrustedProjects;
import com.intellij.openapi.Disposable;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.EditorFactory;
import com.intellij.openapi.editor.event.CaretEvent;
import com.intellij.openapi.editor.event.CaretListener;
import com.intellij.openapi.editor.event.DocumentEvent;
import com.intellij.openapi.editor.event.DocumentListener;
import com.intellij.openapi.editor.event.SelectionEvent;
import com.intellij.openapi.editor.event.SelectionListener;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileDocumentManagerListener;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.vfs.VirtualFileManager;
import com.intellij.openapi.vfs.newvfs.BulkFileListener;
import com.intellij.openapi.vfs.newvfs.events.VFileEvent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import javax.swing.JTextArea;
import javax.swing.SwingUtilities;
import javax.swing.BorderFactory;
import java.awt.Color;

/** IDE inspection is local, opt-in and read-only. Mutations require the explicit Tools menu actions. */
public final class ProjectSession implements Disposable {
    private final Project project;
    private final Path root;
    private final ScheduledThreadPoolExecutor worker = thread("local host");
    private final ScheduledThreadPoolExecutor watchdog = thread("timeout");
    private final LocalHost host = new LocalHost(watchdog);
    private final AtomicLong generation = new AtomicLong();
    private ScheduledFuture<?> pending;
    private volatile boolean closed;
    private Editor showing;
    private JTextArea panel;

    private static ScheduledThreadPoolExecutor thread(String label) {
        var executor = new ScheduledThreadPoolExecutor(1, task -> {
            var thread = new Thread(task, "Kairos " + label);
            thread.setDaemon(true);
            return thread;
        });
        executor.setRemoveOnCancelPolicy(true);
        return executor;
    }

    public ProjectSession(Project project) {
        this.project = project;
        String base = project.getBasePath();
        root = base == null ? null : Path.of(base).toAbsolutePath().normalize();
        var emitter = EditorFactory.getInstance().getEventMulticaster();
        emitter.addCaretListener(new CaretListener() {
            @Override public void caretPositionChanged(CaretEvent event) {
                if (event.getEditor().getProject() == project) refresh();
            }
        }, this);
        emitter.addSelectionListener(new SelectionListener() {
            @Override public void selectionChanged(SelectionEvent event) {
                if (event.getEditor().getProject() == project) refresh();
            }
        }, this);
        emitter.addDocumentListener(new DocumentListener() {
            @Override public void documentChanged(DocumentEvent e) {
                if (local(FileDocumentManager.getInstance().getFile(e.getDocument()))) refresh();
            }
        }, this);
        var connection = ApplicationManager.getApplication().getMessageBus().connect(this);
        connection.subscribe(FileDocumentManagerListener.TOPIC, new FileDocumentManagerListener() {
            @Override public void beforeDocumentSaving(com.intellij.openapi.editor.Document doc) {
                if (local(FileDocumentManager.getInstance().getFile(doc))) refresh();
            }
        });
        connection.subscribe(VirtualFileManager.VFS_CHANGES, new BulkFileListener() {
            @Override public void after(List<? extends VFileEvent> events) {
                if (root == null || closed) return;
                for (VFileEvent event : events) {
                    if (event.getPath().startsWith(project.getBasePath() + "/") ||
                            local(event.getFile())) { refresh(); break; }
                }
            }
        });
    }

    private boolean local(VirtualFile file) {
        return root != null && file != null && file.isInLocalFileSystem() &&
                file.toNioPath().normalize().startsWith(root);
    }

    private boolean available() {
        return !closed && root != null && !project.isDisposed() && TrustedProjects.isProjectTrusted(project);
    }

    private boolean clean() {
        var files = FileDocumentManager.getInstance();
        for (var doc : files.getUnsavedDocuments()) if (local(files.getFile(doc))) return false;
        return true;
    }

    private Editor selected() {
        if (!available()) return null;
        var editor = FileEditorManager.getInstance(project).getSelectedTextEditor();
        if (editor == null || editor.isDisposed() || editor.isViewer()) return null;
        VirtualFile file = editor.getVirtualFile();
        return local(file) && file.isValid() && "py".equalsIgnoreCase(file.getExtension()) ? editor : null;
    }

    private void onEdt(Runnable task) {
        if (closed) return;
        if (SwingUtilities.isEventDispatchThread()) task.run();
        else ApplicationManager.getApplication().invokeLater(() -> { if (!closed) task.run(); });
    }

    void released(Editor editor) {
        onEdt(() -> { if (editor == showing) { generation.incrementAndGet(); hide(); } });
    }

    void refresh() {
        long ticket = generation.incrementAndGet();
        onEdt(() -> {
            if (ticket != generation.get()) return;
            hide();
            if (pending != null) pending.cancel(false);
            if (!available()) return;
            // A file-open event can precede selection. Resolve the destination after the EDT settles.
            pending = worker.schedule(() -> onEdt(() -> {
                if (ticket != generation.get()) return;
                Editor editor = selected();
                if (editor == null || !clean()) return;
                String key = Evidence.key(editor);
                if (key == null) return;
                JsonObject args = new JsonObject();
                args.addProperty("key", key);
                submit(editor, key, ticket, "deliver", args);
            }), 150, TimeUnit.MILLISECONDS);
        });
    }

    void mutate(Editor editor, String method, JsonObject args) {
        if (editor != selected() || !clean()) return;
        String key = Evidence.key(editor);
        if (key == null || !key.equals(args.get("key").getAsString())) return;
        hide();
        submit(editor, key, generation.incrementAndGet(), method, args);
    }

    private void submit(Editor editor, String key, long ticket, String method, JsonObject args) {
        final Path file = editor.getVirtualFile().toNioPath();
        worker.execute(() -> {
            if (closed || ticket != generation.get()) return;
            boolean write = !"deliver".equals(method);
            Settings options = Settings.read(root);
            if (options == null) { host.disconnect(); return; }
            try {
                if (!file.toRealPath().startsWith(options.root())) return;
                if (!write) args.addProperty("intent", options.intent());
                JsonObject result = host.request(options,method,args);
                if (closed || ticket != generation.get() || !options.equals(Settings.read(root))) return;
                String message = write ? null : Evidence.render(key,result);
                onEdt(() -> {
                    if (ticket != generation.get() || selected() != editor ||
                            !key.equals(Evidence.key(editor)) || !clean()) return;
                    if (write) refresh();
                    else if (message != null) show(editor,message);
                });
            } catch (Exception ignored) {
                onEdt(() -> {
                    if (ticket == generation.get() && selected() == editor && clean()) {
                        show(editor,"Kairos · " + key + "  |  Local check failed. Verify the source and host configuration.");
                    }
                });
            }
        });
    }

    private void show(Editor editor, String message) {
        hide();
        if (editor.getHeaderComponent() != null) return;  // Never replace the IDE's own search or plugin UI.
        JTextArea text = new JTextArea(message);
        text.setName("Kairos.CallEvidence");
        text.getAccessibleContext().setAccessibleName("Kairos call evidence");
        text.setLineWrap(true);
        text.setWrapStyleWord(true);
        text.setEditable(false);
        text.setBorder(BorderFactory.createCompoundBorder(BorderFactory.createMatteBorder(0,3,0,0,new Color(39,143,121)),
                BorderFactory.createEmptyBorder(7,10,7,10)));
        text.setFont(editor.getContentComponent().getFont());
        panel = text;
        showing = editor;
        editor.setHeaderComponent(text);
    }

    private void hide() {
        if (showing != null && !showing.isDisposed() && showing.getHeaderComponent() == panel) {
            showing.setHeaderComponent(null);
        }
        if (panel != null) panel.setText("");
        panel = null;
        showing = null;
    }

    @Override public void dispose() {
        closed = true;
        generation.incrementAndGet();
        host.close();
        worker.shutdownNow();
        watchdog.shutdownNow();
        if (SwingUtilities.isEventDispatchThread()) hide();
        else SwingUtilities.invokeLater(this::hide);
    }
}
