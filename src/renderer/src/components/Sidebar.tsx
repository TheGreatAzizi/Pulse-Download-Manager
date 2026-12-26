import { useMemo } from 'react'
import {
  Activity,
  AlertTriangle,
  AppWindow,
  ChartColumn,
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
  BookOpen,
  Radio,
  Music,
  Podcast,
  PauseCircle,
  Server,
  Share2,
  Settings,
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

export function Sidebar(): React.JSX.Element {
  const { t, view, setView, tasks, stats, system, setSettingsOpen, settings, patchSettings, lang, queueFilter, setQueueFilter, setQueuesOpen } =
    useApp()
  const copy = queueCopy[lang]
  const now = useNow(30_000)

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

  const free = system?.freeDisk || 0

  return (
    <aside className="flex w-[236px] shrink-0 flex-col border-e border-line/70 bg-panel">
      <nav className="scroll-y flex-1 px-2.5 py-3.5">
        <Section title={t.nav.library}>
          <Item icon={<LayoutGrid size={16} />} label={t.nav.all} count={counts.all} active={view === 'all' && !queueFilter} onClick={() => selectView('all')} />
          <Item
            icon={<Activity size={16} />}
            label={t.nav.active}
            count={counts.active}
            active={view === 'active'}
            onClick={() => selectView('active')}
            live={counts.active > 0}
          />
          <Item icon={<CircleCheck size={16} />} label={t.nav.completed} count={counts.completed} active={view === 'completed'} onClick={() => selectView('completed')} />
          <Item icon={<PauseCircle size={16} />} label={t.nav.paused} count={counts.paused} active={view === 'paused'} onClick={() => selectView('paused')} />
          <Item icon={<AlertTriangle size={16} />} label={t.nav.error} count={counts.error} active={view === 'error'} onClick={() => selectView('error')} danger={counts.error > 0} />
          <Item icon={<ChartColumn size={16} />} label={t.nav.usage} count={0} active={view === 'usage'} onClick={() => selectView('usage')} />
        </Section>

        <Section title={copy.section}>
          {settings.queues.map((queue) => {
            const label = queue.id === DEFAULT_QUEUE_ID ? copy.defaultQueue : queue.name || copy.defaultQueue
            const state = queueWindow(queue, now)
            return (
              <Item
                key={queue.id}
                icon={<ListChecks size={16} />}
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
          <button
            type="button"
            onClick={() => setQueuesOpen(true)}
            className="mt-1 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12px] font-medium text-muted transition hover:bg-elev2/70 hover:text-ink"
          >
            <SlidersHorizontal size={15} className="text-faint" />
            {copy.manage}
          </button>
        </Section>

        <Section title={t.nav.sources}>
          <Item icon={<Youtube size={16} />} label={t.nav.youtube} count={counts.youtube} active={view === 'youtube'} onClick={() => selectView('youtube')} />
          <Item icon={<Podcast size={16} />} label={t.nav.podcast} count={counts.podcast} active={view === 'podcast'} onClick={() => selectView('podcast')} />
          <Item icon={<Magnet size={16} />} label={t.nav.torrents} count={counts.torrents} active={view === 'torrents'} onClick={() => selectView('torrents')} />
          <Item icon={<Globe size={16} />} label={t.nav.direct} count={counts.direct} active={view === 'direct'} onClick={() => selectView('direct')} />
          <Item icon={<Server size={16} />} label={t.nav.ftp} count={counts.ftp} active={view === 'ftp'} onClick={() => selectView('ftp')} />
          <Item icon={<GitBranch size={16} />} label={t.nav.github} count={0} active={view === 'github'} onClick={() => selectView('github')} />
          <Item icon={<BookOpen size={16} />} label={t.nav.manga} count={0} active={view === 'manga'} onClick={() => selectView('manga')} />
          <Item icon={<Radio size={16} />} label={t.nav.nyaa} count={0} active={view === 'nyaa'} onClick={() => selectView('nyaa')} />
          <Item icon={<Share2 size={16} />} label={t.nav.share} count={0} active={view === 'share'} onClick={() => selectView('share')} />
          <Item icon={<MonitorDown size={16} />} label={t.nav.os} count={0} active={view === 'os'} onClick={() => selectView('os')} />
        </Section>

        <Section title={t.nav.files}>
          <Item icon={<Film size={16} />} label={t.nav.video} count={counts.video} active={view === 'video'} onClick={() => selectView('video')} />
          <Item icon={<Music size={16} />} label={t.nav.audio} count={counts.audio} active={view === 'audio'} onClick={() => selectView('audio')} />
          <Item icon={<ImageIcon size={16} />} label={t.nav.image} count={counts.image} active={view === 'image'} onClick={() => selectView('image')} />
          <Item icon={<FileArchive size={16} />} label={t.nav.archive} count={counts.archive} active={view === 'archive'} onClick={() => selectView('archive')} />
          <Item icon={<FileText size={16} />} label={t.nav.document} count={counts.document} active={view === 'document'} onClick={() => selectView('document')} />
          <Item icon={<AppWindow size={16} />} label={t.nav.app} count={counts.app} active={view === 'app'} onClick={() => selectView('app')} />
        </Section>
      </nav>

      <div className="shrink-0 space-y-2 border-t border-line/70 p-2.5">
        <button
          type="button"
          onClick={() => void window.pulse.revealDir(settings.downloadDir)}
          className="group w-full rounded-lg border border-line/80 bg-elev/50 p-2.5 text-start transition hover:border-line2 hover:bg-elev2/70"
        >
          <div className="flex items-center gap-2">
            <div className="grid h-7 w-7 place-items-center rounded-md bg-elev2 text-muted">
              <HardDrive size={14} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] text-muted">{t.stats.free}</div>
              <div className="text-[12px] font-semibold tabular">
                <span dir="ltr" className="inline-block">
                  {formatBytes(free)}
                </span>
              </div>
            </div>
            <FolderOpen size={14} className="text-faint transition group-hover:text-ink" />
          </div>
          <div className="mt-2 truncate text-[9.5px] text-faint" dir="ltr">
            {settings.downloadDir}
          </div>
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex h-9 flex-1 items-center gap-2 rounded-lg px-2.5 text-[11.5px] font-medium text-muted transition hover:bg-elev2 hover:text-ink"
          >
            <Settings size={15} />
            {t.toolbar.settings}
          </button>
          <select
            value={settings.language}
            onChange={(e) => patchSettings({ language: e.target.value as 'en'|'fa'|'ja'|'ru' })}
            className="chip h-9 rounded-lg! px-2! bg-elev2/70 text-[11px] font-semibold"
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
          <div className="px-1 text-[10px] text-faint">
            {stats.queuedCount} {t.stats.queued}
          </div>
        ) : null}
      </div>
    </aside>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mb-4">
      <div className="mb-1.5 px-2.5 text-[10px] font-semibold text-faint">
        {title}
      </div>
      <div className="space-y-0.5">{children}</div>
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
        'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12px] transition',
        active
          ? 'bg-elev2 font-semibold text-ink'
          : 'font-medium text-muted hover:bg-elev2/70 hover:text-ink'
      )}
    >
      <span
        className={cn(
          'relative transition',
          active ? 'text-brand' : danger ? 'text-bad/80' : 'text-faint group-hover:text-muted'
        )}
      >
        {icon}
        {live ? (
          <span className="absolute -end-1 -top-1 h-1.5 w-1.5 rounded-full bg-ok" />
        ) : null}

      </span>
      <span className="flex-1 truncate text-start">{label}</span>
      {count > 0 ? (
        <span
          className={cn(
            'min-w-[20px] rounded px-1 py-[1px] text-center text-[9.5px] font-semibold tabular',
            active ? 'bg-brand/20 text-brand' : 'bg-elev2/80 text-faint'
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  )
}
