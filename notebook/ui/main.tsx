import { useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import { Notebook } from "./controller"
import { loadIcons } from './pageIcons'
import Shell from "./Shell"
import Settings from './Settings'
import Personalize from './Personalize'
import Skills from './Skills'
import Chats from './Chats'
import ArchiveDialog from './ArchiveDialog'
import AiSetup from './AiSetup'
import Guide from './Guide'
import { useTooltips } from './tooltips'
import { useFieldCaretMotion } from './fieldCaretMotion'
import { scheduleUpdates } from './UpdateSettings'
import "./modals.css"
import './typography.css'

const notebook = new Notebook()
scheduleUpdates(message => notebook.workspace().notify(message))
Object.assign(window, { requestClose: notebook.close, requestQuit: notebook.quit })
window.addEventListener("keydown", notebook.shortcut, true)
window.addEventListener("focus", notebook.refresh)
window.addEventListener(
  "blur",
  () =>
    void notebook
      .workspace()
      .save()
      .catch(() => {}),
)
window.addEventListener("keydown", (e) => {
  if (e.key === "F5" || (e.ctrlKey && e.code === "KeyR")) e.preventDefault()
})

function Modal() {
  const dialog = notebook.dialog!
  const modal = useRef<HTMLDialogElement>(null)
  const name = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const el = modal.current!
    el.showModal()
    name.current?.select()
    return () => el.close()
  }, [])
  const heading = {
    bin: "Trash",
    create: dialog.kind === "create" && dialog.file ? "New subpage" : "New page",
    rename: "Rename page",
    trash: "Move to Trash?",
    purge: "Permanently delete?",
    conflict: "Changes could not be saved",
  }[dialog.kind]
  return (
    <dialog
      className="nf-prompt"
      ref={modal}
      onCancel={notebook.dismiss}
      onClick={(e) => {
        if (e.target === modal.current) notebook.dismiss()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          notebook.confirm(name.current?.value ?? "")
        }}
      >
        <strong>{heading}</strong>
        {dialog.kind === "bin" ? (
          <>
            <p>Pages in Trash are permanently deleted after 30 days.</p>
            {!dialog.items.length && <p>Trash is empty.</p>}
            {dialog.items.map((item) => (
              <div key={item.id} title={item.original_file}>
                <span>{item.title}</span>
                <button type="button" onClick={() => notebook.confirm(item.id)}>
                  Restore
                </button>
                <button type="button" className="nf-danger" onClick={()=>notebook.purgeTrash(item)}>Permanently Delete</button>
              </div>
            ))}
            <footer>
              <button type="button" onClick={notebook.dismiss}>
                Done
              </button>
            </footer>
          </>
        ) : dialog.kind === "conflict" ? (
          <>
            <p>
              Your edits are still open. Save them to a new page, or reload the copy on disk and lose your
              unsaved changes.
            </p>
            <footer>
              <button type="button" onClick={notebook.dismiss}>
                Keep editing
              </button>
              <button type="button" onClick={() => notebook.confirm("reload")}>
                Reload
              </button>
              <button className="nf-primary" type="button" onClick={() => notebook.confirm("copy")}>
                Save a copy
              </button>
            </footer>
          </>
        ) : (
          <>
            {dialog.kind==='purge' ? <p>“{dialog.title}” and its subpages will be permanently deleted. This cannot be undone.</p> : dialog.kind === "trash" ? (
              <p>“{dialog.title}” and its subpages can be restored from Trash.</p>
            ) : (
              <input
                aria-label="Page name"
                placeholder="Untitled"
                autoFocus
                ref={name}
                defaultValue={dialog.title}
                required
                maxLength={160}
              />
            )}
            <footer>
              <button type="button" onClick={notebook.dismiss}>
                Cancel
              </button>
              <button className={dialog.kind === "trash" || dialog.kind==='purge' ? "nf-danger" : "nf-primary"} type="submit">
                {dialog.kind==='purge' ? 'Permanently Delete' : dialog.kind === "trash" ? "Move to Trash" : dialog.kind === "rename" ? "Rename" : "Create"}
              </button>
            </footer>
          </>
        )}
      </form>
    </dialog>
  )
}
function App() {
  useTooltips()
  useSyncExternalStore(notebook.subscribe, notebook.snapshot)
  const w=notebook.workspace()
  useFieldCaretMotion(w.settings.motion)
  const close=()=>notebook.showOverlay(null)
  return (
    <>
      {notebook.ready ? (
        <Shell w={w} />
      ) : (
        notebook.message && <button onClick={notebook.start}>Retry opening notebook</button>
      )}
      {notebook.dialog && <Modal />}
      {notebook.overlay==='settings' && <Settings w={w} close={close} initialCategory={w.settingsCategory}/>}
      {notebook.overlay==='ai-setup' && <AiSetup w={w} close={close}/>}
      {notebook.guideOpen && <Guide w={w}/>}
      {notebook.overlay==='archive' && <ArchiveDialog w={w} close={close}/>}
      {notebook.overlay==='chats' && <Chats w={w} close={close}/>}
      {notebook.overlay==='personalize' && <Personalize w={w} close={close}/>}
      {notebook.overlay==='skills' && <Skills w={w} close={close}/>}
      {notebook.message && (
        <div className="nf-toast" role="status">
          {notebook.message}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById("root")!).render(<App />)
void loadIcons().then(notebook.start)
