import { useId, useLayoutEffect, useRef, useState } from 'react'
import { MagicWandIcon, PencilSimpleIcon, PlusIcon, TrashIcon, XIcon } from '@phosphor-icons/react'
import type { Skill, Workspace } from './types'
import './Skills.css'

type View =
  | { mode: 'list'; focus?: string }
  | { mode: 'edit'; skill?: Skill }
  | { mode: 'delete'; skill: Skill }

// The composer's built-in slash commands share the same picker as local skills.
const builtIns = new Set(['compact', 'mcp', 'summarize', 'translate', 'flashcards', 'quiz', 'find', 'new', 'mention', 'personalize', 'skills'])

function nameError(name: string, skills: Skill[], original?: Skill) {
  if (!name) return 'Enter a skill name.'
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(name)) {
    return 'Start with a letter or number. Use only letters, numbers, hyphens and underscores.'
  }
  const key = name.toLowerCase()
  if (builtIns.has(key)) return `/${name} is a built-in command. Choose a different name.`
  if (skills.some(skill => skill.name !== original?.name && skill.name.normalize().toLowerCase() === key)) {
    return `/${name} is already in use. Choose a different name.`
  }
}

function SkillEditor({ skills, original, save, cancel }: {
  skills: Skill[]; original?: Skill; save: (skill: Skill) => void; cancel: () => void
}) {
  const id = useId()
  const [name, setName] = useState(original?.name ?? '')
  const [prompt, setPrompt] = useState(original?.prompt ?? '')
  const [submitted, setSubmitted] = useState(false)
  const cleanName = name.trim().normalize()
  const invalidName = nameError(cleanName, skills, original)
  const invalidPrompt = !prompt.trim()

  return <form aria-label={original ? 'Edit skill' : 'Add skill'} noValidate onSubmit={event => {
    event.preventDefault()
    setSubmitted(true)
    if (invalidName || invalidPrompt) {
      event.currentTarget.querySelector<HTMLElement>(invalidName ? 'input' : 'textarea')?.focus()
      return
    }
    save({ name: cleanName, prompt: prompt.trim() })
  }}>
    <label htmlFor={`${id}-name`}>Skill name</label>
    <div className="nf-skills-name">
      <span aria-hidden>/</span>
      <input id={`${id}-name`} data-focus required autoComplete="off" spellCheck={false}
        value={name} placeholder="meeting-notes" onChange={e => setName(e.target.value.replace(/^\s*\//, ''))}
        aria-invalid={submitted && !!invalidName} aria-describedby={submitted && invalidName ? `${id}-error` : undefined} />
    </div>
    {submitted && invalidName && <div id={`${id}-error`} role="alert">{invalidName}</div>}
    <label htmlFor={`${id}-prompt`}>Prompt</label>
    <textarea id={`${id}-prompt`} required value={prompt} onChange={e => setPrompt(e.target.value)}
      placeholder="Turn these meeting notes into a short summary and a checklist of next steps."
      aria-invalid={submitted && invalidPrompt} aria-describedby={submitted && invalidPrompt ? `${id}-empty` : undefined} />
    {submitted && invalidPrompt && <div id={`${id}-empty`} role="alert">Enter a prompt for this skill.</div>}
    <footer>
      <small>Saved on this device</small>
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="submit" className="nf-skills-primary">Save</button>
    </footer>
  </form>
}

export default function Skills({ w, close }: { w: Workspace; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const backdrop = useRef(false)
  const id = useId()
  const [view, setView] = useState<View>(w.skills.length ? { mode: 'list' } : { mode: 'edit' })
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLElement>('[data-focus="true"]')?.focus()
  }, [view])

  function show(next: View) {
    setError('')
    setView(next)
  }

  function save(skills: Skill[], focus?: string) {
    try {
      w.saveSkills(skills)
      show(skills.length ? { mode: 'list', focus } : { mode: 'edit' })
    } catch {
      setError('Couldn’t save skills on this device. Check your available storage and try again.')
    }
  }

  return <dialog className="nf-skills" ref={dialog} aria-labelledby={id} aria-describedby={`${id}-usage`}
    data-motion={w.settings.motion} onCancel={e => { e.preventDefault(); close() }}
    onPointerDown={e => { backdrop.current = e.target === e.currentTarget }}
    onClick={e => { if (backdrop.current && e.target === e.currentTarget) close() }}>
    <div className="nf-skills-panel">
      <header>
        <h2 id={id}><MagicWandIcon size={21} aria-hidden />Skills</h2>
        <button type="button" className="nf-skills-icon" title="Close skills (Esc)" aria-label="Close skills"
          onClick={close}><XIcon size={16} aria-hidden /></button>
      </header>
      <p id={`${id}-usage`}>Type <kbd>/</kbd> in AI chat to add a prompt to your draft without sending it.</p>

      {view.mode === 'edit' ? <SkillEditor skills={w.skills} original={view.skill}
        cancel={() => w.skills.length ? show({ mode: 'list', focus: view.skill?.name }) : close()}
        save={skill => save(view.skill
          ? w.skills.map(item => item.name === view.skill?.name ? skill : item)
          : [...w.skills, skill], skill.name)} /> : <>
        <div className="nf-skills-toolbar">
          <small>Saved on this device</small>
          <button type="button" className="nf-skills-primary" data-focus={view.mode === 'list' && !view.focus}
            onClick={() => show({ mode: 'edit' })}><PlusIcon size={14} weight="bold" aria-hidden />Add skill</button>
        </div>
        <ul aria-label="Saved skills">
          {w.skills.map((skill, index) => <li key={skill.name}>
            {view.mode === 'delete' && view.skill.name === skill.name ? <>
              <span id={`${id}-confirm`}>Delete <strong>/{skill.name}</strong>?</span>
              <button type="button" className="nf-skills-danger" aria-describedby={`${id}-confirm`} onClick={() => {
                const remaining = w.skills.filter(item => item.name !== skill.name)
                save(remaining, (remaining[index] ?? remaining.at(-1))?.name)
              }}>Delete</button>
              <button type="button" data-focus aria-describedby={`${id}-confirm`}
                onClick={() => show({ mode: 'list', focus: skill.name })}>Cancel</button>
            </> : <>
              <button type="button" className="nf-skills-edit" aria-label={`Edit /${skill.name}`}
                data-focus={view.mode === 'list' && view.focus === skill.name}
                onClick={() => show({ mode: 'edit', skill })}>
                <span><strong>/{skill.name}</strong><small>{skill.prompt}</small></span>
                <PencilSimpleIcon size={16} aria-hidden />
              </button>
              <button type="button" className="nf-skills-icon nf-skills-remove" aria-label={`Delete /${skill.name}`}
                title="Delete skill" onClick={() => show({ mode: 'delete', skill })}><TrashIcon size={16} aria-hidden /></button>
            </>}
          </li>)}
        </ul>
      </>}
      {error && <div role="alert">{error}</div>}
    </div>
  </dialog>
}
