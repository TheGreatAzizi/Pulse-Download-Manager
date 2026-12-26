import { useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  AppWindow,
  BookOpen,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  FileArchive,
  FileText,
  Film,
  FolderOpen,
  GitBranch,
  Globe,
  HardDrive,
  Image as ImageIcon,
  LayoutGrid,
  ListChecks,
  Magnet,
  MonitorDown,
  Music,
  PauseCircle,
  Podcast,
  Radio,
  Server,
  Settings,
  Share2,
  SlidersHorizontal,
  Video as Youtube
} from 'lucide-react'
import type { DownloadTask } from '@shared/types'
import { DEFAULT_QUEUE_ID, queueWindow, resolveQueueId } from '@shared/queues'
import { useApp, type ViewId } from '../state'
import { queueCopy } from '../queueI18n'
import { cn, formatBytes } from '../lib/format'
import { queueStatusTitle } from '../lib/schedule'
import { useNow } from '../lib/useNow'

const isActive = (t: DownloadTask): boolean =>
  t.status === 'downloading' || t.status === 'connecting' || t.status === 'verifying'

type CollapsibleKey = 'tools' | 'sources' | 'categories'

const SIDEBAR_PREF_KEY = 'pulse.sidebar.sections'

function loadSectionState(): Record<CollapsibleKey, boolean> {
  const defaults: Record<CollapsibleKey, boolean> = {
    tools: false,
    sources: false,
    categories: false
  }
  try {
    const raw = localStorage.getItem(SIDEBAR_PREF_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Record<CollapsibleKey, boolean>>
    return {
      tools: typeof parsed.tools === 'boolean' ? parsed.tools : false,
      sources: typeof parsed.sources === 'boolean' ? parsed.sources : false,
      categories: typeof parsed.categories === 'boolean' ? parsed.categories : false
    }
  } catch {
    return defaults
  }
}

export function Sidebar(): React.JSX.Element {
  const {
    t,
    view,
    setView,
    tasks,
    stats,
    system,
    setSettingsOpen,
    settings,
    patchSettings,
    lang,
    queueFilter,
    setQueueFilter,
    setQueuesOpen
  } = useApp()
  const copy = queueCopy[lang]
  const now = useNow(30_000)
  const [openSections, setOpenSections] = useState<Record<CollapsibleKey, boolean>>(loadSectionState)

  const toggleSection = (key: CollapsibleKey): void => {
    setOpenSections((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      try {
        localStorage.setItem(SIDEBAR_PREF_KEY, JSON.stringify(next))
      } catch {
        /* ignore storage failures */
      }
      return next
    })
  }

  const selectView = (next: ViewId): void => {
    setView(next)
    setQueueFilter(null)
  }

  const queueCount = (id: string): number =>
    tasks.filter((task) => resolveQueueId(settings.queues, task.queueId) === id).length

  const counts = useMemo(() => {
    const c = {
      all: tasks.length,
      active: 0,
      completed: 0,
      paused: 0,
      error: 0,
      youtube: 0,
      podcast: 0,
      torrents: 0,
      direct: 0,
      ftp: 0,
      video: 0,
      audio: 0,
      image: 0,
      archive: 0,
      document: 0,
      app: 0,
      other: 0
    }
    for (const task of tasks) {
      if (isActive(task) || task.status === 'queued' || task.status === 'scheduled' || task.queuedForLater) c.active++
      if (task.status === 'completed') c.completed++
      if (task.status === 'paused' && !task.queuedForLater) c.paused++
      if (task.status === 'error' || task.status === 'canceled') c.error++
      if (task.kind === 'youtube') c.youtube++
      else if (task.kind === 'podcast') c.podcast++
      else if (task.kind === 'torrent') c.torrents++
      else if (task.kind === 'ftp') c.ftp++
      else c.direct++
      const cat = (task.category || 'other') as keyof typeof c
      if (cat in c) c[cat]++
    }
    return c
  }, [tasks])

  const inTools = view === 'github' || view === 'manga' || view === 'nyaa' || view === 'share' || view === 'os'
  const inSources =
    view === 'youtube' || view === 'podcast' || view === 'torrents' || view === 'direct' || view === 'ftp'
  const inCategories =
    view === 'video' || view === 'audio' || view === 'image' || view === 'archive' || view === 'document' || view === 'app'

  const free = system?.freeDisk || 0

  return (
    <aside className="flex w-[228px] shrink-0 flex-col border-e border-line/50 bg-panel">
      <nav className="scroll-y flex-1 px-2.5 py-3">
        <Section title={t.nav.library}>
          <Item
            icon={<LayoutGrid size={15} />}
            label={t.nav.all}
            count={counts.all}
            active={view === 'all' && !queueFilter}
            onClick={() => selectView('all')}
          />
          <Item
            icon={<Activity size={15} />}
            label={t.nav.active}
            count={counts.active}
            active={view === 'active'}
            onClick={() => selectView('active')}
            live={counts.active > 0}
          />
          <Item
            icon={<CircleCheck size={15} />}
            label={t.nav.completed}
            count={counts.completed}
            active={view === 'completed'}
            onClick={() => selectView('completed')}
          />
          <Item
            icon={<PauseCircle size={15} />}
            label={t.nav.paused}
            count={counts.paused}
            active={view === 'paused'}
            onClick={() => selectView('paused')}
          />
          <Item
            icon={<AlertTriangle size={15} />}
            label={t.nav.error}
            count={counts.error}
            active={view === 'error'}
            onClick={() => selectView('error')}
            danger={counts.error > 0}
          />
          <Item
            icon={<ChartColumn size={15} />}
            label={t.nav.usage}
            count={0}
            active={view === 'usage'}
            onClick={() => selectView('usage')}
          />
        </Section>

        <Section
          title={copy.section}
          action={
            <button
              type="button"
              onClick={() => setQueuesOpen(true)}
              title={copy.manage}
              aria-label={copy.manage}
              className="grid h-5 w-5 place-items-center rounded-md text-faint transition hover:bg-elev2 hover:text-ink"
            >
              <SlidersHorizontal size={12} />
            </button>
          }
        >
          {settings.queues.map((queue) => {
            const label = queue.id === DEFAULT_QUEUE_ID ? copy.defaultQueue : queue.name || copy.defaultQueue
            const state = queueWindow(queue, now)
            return (
              <Item
                key={queue.id}
                icon={<ListChecks size={15} />}
                label={label}
                count={queueCount(queue.id)}
                active={view === 'all' && queueFilter === queue.id}
                onClick={() => {
                  setView('all')
                  setQueueFilter(queue.id)
                }}
                live={queue.enabled && state.open}
                title={queueStatusTitle(queue, state, copy, lang)}
              />
            )
          })}
        </Section>

        <CollapsibleSection
          title={t.nav.tools}
          open={openSections.tools}
          onToggle={() => toggleSection('tools')}
          hasActive={!openSections.tools && inTools}
        >
          <Item icon={<GitBranch size={15} />} label={t.nav.github} count={0} active={view === 'github'} onClick={() => selectView('github')} />
          <Item icon={<BookOpen size={15} />} label={t.nav.manga} count={0} active={view === 'manga'} onClick={() => selectView('manga')} />
          <Item icon={<Radio size={15} />} label={t.nav.nyaa} count={0} active={view === 'nyaa'} onClick={() => selectView('nyaa')} />
          <Item icon={<Share2 size={15} />} label={t.nav.share} count={0} active={view === 'share'} onClick={() => selectView('share')} />
          <Item icon={<MonitorDown size={15} />} label={t.nav.os} count={0} active={view === 'os'} onClick={() => selectView('os')} />
        </CollapsibleSection>

        <CollapsibleSection
          title={t.nav.sources}
          open={openSections.sources}
          onToggle={() => toggleSection('sources')}
          hasActive={!openSections.sources && inSources}
        >
          <Item icon={<Youtube size={15} />} label={t.nav.youtube} count={counts.youtube} active={view === 'youtube'} onClick={() => selectView('youtube')} />
          <Item icon={<Podcast size={15} />} label={t.nav.podcast} count={counts.podcast} active={view === 'podcast'} onClick={() => selectView('podcast')} />
          <Item icon={<Magnet size={15} />} label={t.nav.torrents} count={counts.torrents} active={view === 'torrents'} onClick={() => selectView('torrents')} />
          <Item icon={<Globe size={15} />} label={t.nav.direct} count={counts.direct} active={view === 'direct'} onClick={() => selectView('direct')} />
          <Item icon={<Server size={15} />} label={t.nav.ftp} count={counts.ftp} active={view === 'ftp'} onClick={() => selectView('ftp')} />
        </CollapsibleSection>

        <CollapsibleSection
          title={t.nav.files}
          open={openSections.categories}
          onToggle={() => toggleSection('categories')}
          hasActive={!openSections.categories && inCategories}
        >
          <Item icon={<Film size={15} />} label={t.nav.video} count={counts.video} active={view === 'video'} onClick={() => selectView('video')} />
          <Item icon={<Music size={15} />} label={t.nav.audio} count={counts.audio} active={view === 'audio'} onClick={() => selectView('audio')} />
          <Item icon={<ImageIcon size={15} />} label={t.nav.image} count={counts.image} active={view === 'image'} onClick={() => selectView('image')} />
          <Item icon={<FileArchive size={15} />} label={t.nav.archive} count={counts.archive} active={view === 'archive'} onClick={() => selectView('archive')} />
          <Item icon={<FileText size={15} />} label={t.nav.document} count={counts.document} active={view === 'document'} onClick={() => selectView('document')} />
          <Item icon={<AppWindow size={15} />} label={t.nav.app} count={counts.app} active={view === 'app'} onClick={() => selectView('app')} />
        </CollapsibleSection>
      </nav>

      <div className="shrink-0 space-y-1.5 border-t border-line/50 px-2.5 py-2.5">
        <button
          type="button"
          onClick={() => void window.pulse.revealDir(settings.downloadDir)}
          title={settings.downloadDir}
          className="group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] text-muted transition hover:bg-elev2/60 hover:text-ink"
        >
          <HardDrive size={13} className="shrink-0 text-faint" />
          <span className="truncate">{t.stats.free}</span>
          <span className="ms-auto shrink-0 font-semibold text-ink/85 tabular" dir="ltr">
            {formatBytes(free)}
          </span>
          <FolderOpen size={12} className="shrink-0 text-faint opacity-0 transition group-hover:opacity-100" />
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex h-8 flex-1 items-center gap-2 rounded-lg px-2 text-[11.5px] font-medium text-muted transition hover:bg-elev2/70 hover:text-ink"
          >
            <Settings size={14} className="text-faint" />
            {t.toolbar.settings}
          </button>
          <select
            value={settings.language}
            onChange={(e) => patchSettings({ language: e.target.value as 'en' | 'fa' | 'ja' | 'ru' })}
            className="h-8 rounded-lg border border-line/70 bg-elev/70 px-2 text-[10.5px] font-semibold text-muted outline-none transition hover:border-line2 hover:text-ink"
            title={t.settings.appearance.language}
            aria-label={t.settings.appearance.language}
          >
            <option value="en">EN</option>
            <option value="fa">FA</option>
            <option value="ja">JA</option>
            <option value="ru">RU</option>
          </select>
        </div>
        {stats && stats.queuedCount > 0 ? (
          <div className="px-2 text-[10px] text-faint tabular">
            {stats.queuedCount} {t.stats.queued}
          </div>
        ) : null}
      </div>
    </aside>
  )
}

function Section({
  title,
  action,
  children
}: {
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-4">
      <div className="mb-1 flex items-center justify-between gap-2 px-2">
        <span className="text-[10px] font-semibold tracking-wide text-faint/90">{title}</span>
        {action}
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  )
}

function CollapsibleSection({
  title,
  open,
  onToggle,
  hasActive,
  children
}: {
  title: string
  open: boolean
  onToggle: () => void
  hasActive: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-start text-[10px] font-semibold tracking-wide text-faint/90 transition hover:bg-elev/60 hover:text-muted"
      >
        {open ? (
          <ChevronDown size={12} className="shrink-0 text-faint" />
        ) : (
          <ChevronRight size={12} className="shrink-0 text-faint rtl:rotate-180" />
        )}
        <span className="flex-1 truncate">{title}</span>
        {hasActive ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand" /> : null}
      </button>
      {open ? <div className="mt-1 space-y-0.5">{children}</div> : null}
    </div>
  )
}

function Item({
  icon,
  label,
  count,
  active,
  onClick,
  live,
  danger,
  title
}: {
  icon: React.ReactNode
  label: string
  count: number
  active: boolean
  onClick: () => void
  live?: boolean
  danger?: boolean
  title?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[6.5px] text-[12px] transition',
        active
          ? 'bg-brand/10 font-semibold text-ink'
          : 'font-medium text-muted hover:bg-elev2/60 hover:text-ink'
      )}
    >
      {active ? (
        <span
          className="absolute start-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-brand"
          aria-hidden="true"
        />
      ) : null}
      <span
        className={cn(
          'relative shrink-0 transition',
          active ? 'text-brand' : danger ? 'text-bad/80' : 'text-faint group-hover:text-muted'
        )}
      >
        {icon}
        {live ? <span className="absolute -end-1 -top-1 h-1.5 w-1.5 rounded-full bg-ok" /> : null}
      </span>
      <span className="flex-1 truncate text-start">{label}</span>
      {count > 0 ? (
        <span
          className={cn(
            'min-w-[18px] rounded-md px-1 py-[1px] text-center text-[9.5px] font-semibold tabular',
            active ? 'bg-brand/15 text-brand' : 'text-faint'
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  )
}
