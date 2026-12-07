import { useEffect, useRef, useState } from 'react'
import {
  Download,
  ExternalLink,
  FastForward,
  Loader2,
  Pause,
  Play,
  Podcast,
  Rewind,
  Search,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import type { PodcastEpisode, PodcastSearchResult, PodcastShow } from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError } from '../lib/format'

type PodcastCopy = {
  searchPlaceholder: string
  search: string
  error: string
  empty: string
  suggestionsHint: string
  searchHint: string
  downloadError: string
  queued: string
  download: string
  play: string
  pause: string
  nowPlaying: string
  playError: string
  episode: string
  noEpisodes: string
  noFeed: string
  feedError: string
  retry: string
  loadingEpisodes: string
  openFeed: string
  audioLoading: string
  skipBack: string
  skipForward: string
  mute: string
  unmute: string
  volume: string
  closePlayer: string
}

type PlayerState = {
  current: number
  duration: number
  paused: boolean
  volume: number
  muted: boolean
  busy: boolean
  error: string
}

type EpisodeStatus = {
  loading: boolean
  error: string
}

const initialPlayer: PlayerState = {
  current: 0,
  duration: 0,
  paused: true,
  volume: 1,
  muted: false,
  busy: false,
  error: ''
}

export function PodcastBrowser(): React.JSX.Element {
  const { t, settings, pushToast } = useApp()
  const copy = t.podcast as PodcastCopy
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<PodcastSearchResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState<string[]>([])
  const [suggestions, setSuggestions] = useState(true)
  const [artworks, setArtworks] = useState<Record<string, string>>({})
  const [episodesById, setEpisodesById] = useState<Record<string, PodcastEpisode[]>>({})
  const [episodeStatus, setEpisodeStatus] = useState<Record<string, EpisodeStatus>>({})
  const [playing, setPlaying] = useState<{ show: PodcastShow; episode: PodcastEpisode } | null>(null)
  const [player, setPlayer] = useState<PlayerState>(initialPlayer)
  const audioRef = useRef<HTMLAudioElement>(null)
  const searchSequence = useRef(0)
  const relayTried = useRef('')
  const playingIdRef = useRef('')
  const artworkRequests = useRef(new Set<string>())
  const episodeRequests = useRef(new Set<string>())

  const loadSuggestions = async (): Promise<void> => {
    const sequence = ++searchSequence.current
    setLoading(true)
    setError('')
    setSuggestions(true)
    try {
      const data = await window.pulse.podcastSuggestions()
      if (sequence === searchSequence.current) setResult(data)
    } catch (err) {
      if (sequence === searchSequence.current) setError(friendlyPodcastError(err, copy.error))
    } finally {
      if (sequence === searchSequence.current) setLoading(false)
    }
  }

  useEffect(() => {
    void loadSuggestions()
  }, [])

  useEffect(() => {
    const audio = audioRef.current
    if (!playing || !audio) return
    const episodeId = playing.episode.id
    let active = true
    relayTried.current = ''
    playingIdRef.current = episodeId
    setPlayer({ ...initialPlayer, volume: audio.volume, muted: audio.muted, busy: true, duration: playing.episode.duration || 0 })
    audio.src = playing.episode.audioUrl
    audio.load()
    void audio.play().catch((error: unknown) => {
      if (!active) return
      setPlayer((state) => ({ ...state, paused: true, busy: false }))
      // Autoplay policy blocks are not media failures; a relay would not help.
      if ((error as DOMException)?.name !== 'NotAllowedError') void relayAudio()
    })
    return () => {
      active = false
      if (playingIdRef.current === episodeId) playingIdRef.current = ''
      audio.pause()
      audio.removeAttribute('src')
    }
  }, [playing?.episode.id])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    audio.volume = player.volume
    audio.muted = player.muted
  }, [player.volume, player.muted])

  const search = async (): Promise<void> => {
    const term = query.trim()
    if (!term) return
    const sequence = ++searchSequence.current
    setSearching(true)
    setLoading(false)
    setError('')
    setResult(null)
    setSuggestions(false)
    try {
      const data = await window.pulse.podcastSearch(term)
      if (sequence === searchSequence.current) setResult(data)
    } catch (err) {
      if (sequence === searchSequence.current) setError(friendlyPodcastError(err, copy.error))
    } finally {
      if (sequence === searchSequence.current) setSearching(false)
    }
  }

  const loadArtwork = async (show: PodcastShow): Promise<void> => {
    if (!show.imageUrl || artworks[show.id] || artworkRequests.current.has(show.id)) return
    artworkRequests.current.add(show.id)
    try {
      const data = await window.pulse.podcastArtwork(show.imageUrl)
      if (data) setArtworks((current) => ({ ...current, [show.id]: data }))
    } catch {
      /* keep the placeholder */
    } finally {
      artworkRequests.current.delete(show.id)
    }
  }

  // The player can outlive the card that started it, so make sure it has artwork.
  useEffect(() => {
    if (playing) void loadArtwork(playing.show)
  }, [playing?.show.id])

  const loadEpisodes = async (show: PodcastShow, force = false): Promise<void> => {
    if (!show.feedUrl || episodeRequests.current.has(show.id)) return
    if (!force && episodesById[show.id]) return
    episodeRequests.current.add(show.id)
    setEpisodeStatus((current) => ({ ...current, [show.id]: { loading: true, error: '' } }))
    try {
      const episodes = await window.pulse.podcastEpisodes(show.feedUrl, show.id, show.imageUrl)
      setEpisodesById((current) => ({ ...current, [show.id]: episodes }))
      setEpisodeStatus((current) => ({ ...current, [show.id]: { loading: false, error: '' } }))
    } catch (err) {
      setEpisodeStatus((current) => ({ ...current, [show.id]: { loading: false, error: friendlyPodcastError(err, copy.feedError) } }))
    } finally {
      episodeRequests.current.delete(show.id)
    }
  }

  const download = async (show: PodcastShow, episode: PodcastEpisode): Promise<void> => {
    setDownloading((items) => [...items, episode.id])
    try {
      await window.pulse.addDownload({
        url: episode.audioUrl,
        fileName: `${safeName(episode.title)}${extension(episode.audioUrl)}`,
        dir: `${settings.downloadDir.replace(/[\\/]$/, '')}/Podcasts/${safeName(show.title)}`,
        title: `${episode.title} · ${show.title}`,
        thumbnail: episode.imageUrl || show.imageUrl,
        podcast: {
          showTitle: show.title,
          episodeTitle: episode.title,
          publisher: show.publisher,
          publishedAt: episode.publishedAt,
          duration: episode.duration,
          feedUrl: show.feedUrl
        }
      })
      pushToast('success', copy.queued)
    } catch (err) {
      pushToast('error', cleanIpcError(err, copy.downloadError))
    } finally {
      setDownloading((items) => items.filter((id) => id !== episode.id))
    }
  }

  const relayAudio = async (): Promise<void> => {
    const audio = audioRef.current
    if (!playing || !audio || playingIdRef.current !== playing.episode.id || relayTried.current === playing.episode.id) return
    const episodeId = playing.episode.id
    relayTried.current = episodeId
    setPlayer((state) => ({ ...state, busy: true, error: '' }))
    try {
      const { data } = await window.pulse.podcastAudioPreview(playing.episode.audioUrl)
      // The user may have switched episodes while the relay was downloading.
      if (playingIdRef.current !== episodeId) return
      audio.src = data
      audio.load()
      await audio.play()
    } catch (err) {
      if (playingIdRef.current === episodeId) {
        setPlayer((state) => ({ ...state, paused: true, error: friendlyPodcastError(err, copy.playError) }))
      }
    } finally {
      if (playingIdRef.current === episodeId) setPlayer((state) => ({ ...state, busy: false }))
    }
  }

  const togglePlayback = (): void => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      setPlayer((state) => ({ ...state, busy: true, error: '' }))
      // A manual retry starts from the publisher URL again, including its fallback.
      if (player.error && playing) {
        relayTried.current = ''
        audio.src = playing.episode.audioUrl
        audio.load()
      }
      void audio.play().catch(() => {
        if (relayTried.current === playing?.episode.id) setPlayer((state) => ({ ...state, busy: false }))
        else void relayAudio()
      })
    } else {
      audio.pause()
    }
  }

  const playEpisode = (show: PodcastShow, episode: PodcastEpisode): void => {
    if (playing?.episode.id === episode.id) {
      togglePlayback()
      return
    }
    // Keep the lazily loaded episode list with the show so "next episode" works.
    setPlaying({ show: { ...show, episodes: episodesById[show.id] || show.episodes }, episode })
  }

  const seekBy = (seconds: number): void => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, Math.min(audio.duration || Number.MAX_SAFE_INTEGER, audio.currentTime + seconds))
  }

  const playNext = (): void => {
    if (!playing) return
    const index = playing.show.episodes.findIndex((item) => item.id === playing.episode.id)
    const next = index >= 0 ? playing.show.episodes[index + 1] : undefined
    if (next) setPlaying({ show: playing.show, episode: next })
    else setPlayer((state) => ({ ...state, paused: true }))
  }

  const progress = player.duration > 0 ? Math.min(100, (player.current / player.duration) * 100) : 0
  const showArtwork = playing ? artworks[playing.show.id] || playing.episode.imageUrl || playing.show.imageUrl : ''
  const isLoading = loading || searching
  const shows = result?.items || []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line/60 px-5 py-3">
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void search() }}>
          <div className="relative min-w-0 flex-1">
            <Search size={15} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchPlaceholder}
              className="field h-10 w-full ps-9 pe-3 text-[12px]"
            />
          </div>
          <button type="submit" disabled={searching || !query.trim()} className="btn btn-primary h-10 px-4 text-[12px]">
            {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            {copy.search}
          </button>
        </form>
        <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
          {suggestions ? `${copy.suggestionsHint} ` : ''}{copy.searchHint}
        </p>
      </div>

      <div className="scroll-y min-h-0 flex-1 px-5 py-4">
        {error ? (
          <div role="alert" className="mb-3 flex items-center gap-3 rounded-xl border border-bad/30 bg-bad/8 p-4 text-[12px] text-bad">
            <span className="min-w-0 flex-1" dir="auto">{error}</span>
            {suggestions ? (
              <button type="button" onClick={() => void loadSuggestions()} disabled={loading} className="btn btn-soft h-7 shrink-0 px-2 text-[10px]">{copy.retry}</button>
            ) : null}
          </div>
        ) : null}
        {isLoading && !result ? <Loader2 size={28} className="mx-auto mt-16 animate-spin text-brand" /> : null}
        {!isLoading && result && shows.length === 0 ? <p className="py-12 text-center text-[12px] text-faint">{copy.empty}</p> : null}
        <div className="space-y-3">
          {shows.map((show) => {
            const status = episodeStatus[show.id]
            return (
              <ShowCard
                key={show.id}
                show={show}
                artwork={artworks[show.id] || show.imageUrl}
                copy={copy}
                downloading={downloading}
                episodes={episodesById[show.id] || []}
                episodesLoading={Boolean(status?.loading)}
                episodesError={status?.error || ''}
                playingId={playing?.episode.id}
                paused={player.paused}
                onVisible={() => void loadArtwork(show)}
                onLoadEpisodes={() => void loadEpisodes(show)}
                onRetry={() => void loadEpisodes(show, true)}
                onPlay={(episode) => playEpisode(show, episode)}
                onDownload={(episode) => void download(show, episode)}
              />
            )
          })}
        </div>
      </div>

      {playing ? (
        <div dir="ltr" className="relative shrink-0 border-t border-line/70 bg-panel/95 shadow-[0_-10px_30px_rgba(0,0,0,0.18)] backdrop-blur">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-brand/15">
            <div className="h-full bg-brand transition-[width] duration-200" style={{ width: `${progress}%` }} />
          </div>
          <div className="flex items-center gap-3 px-4 pb-2.5 pt-3">
            {showArtwork ? (
              <img src={showArtwork} alt="" className="h-12 w-12 shrink-0 rounded-lg bg-elev object-cover shadow-sm" />
            ) : (
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand"><Podcast size={20} /></div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[12px] font-semibold" dir="auto">{playing.episode.title}</span>
                <span className="hidden shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[8.5px] font-medium text-brand sm:inline">{copy.nowPlaying}</span>
              </div>
              <div className="truncate text-[10px] text-muted" dir="auto">{playing.show.title}</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="w-9 shrink-0 text-end text-[9px] tabular-nums text-faint">{formatTime(player.current)}</span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(player.duration, 0.1)}
                  step={0.1}
                  value={Math.min(player.current, player.duration || player.current)}
                  onChange={(event) => {
                    const audio = audioRef.current
                    if (audio) audio.currentTime = Number(event.target.value)
                  }}
                  disabled={!player.duration}
                  aria-label={copy.nowPlaying}
                  className="h-1 flex-1 cursor-pointer accent-brand disabled:cursor-default disabled:opacity-40"
                />
                <span className="w-9 shrink-0 text-[9px] tabular-nums text-faint">{formatTime(player.duration)}</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button type="button" onClick={() => seekBy(-15)} className="icon-btn h-8 w-8" title={copy.skipBack} aria-label={copy.skipBack}><Rewind size={15} /></button>
              <button
                type="button"
                onClick={togglePlayback}
                className="grid h-10 w-10 place-items-center rounded-full bg-brand text-white shadow-md shadow-brand/25 transition hover:bg-brand/90"
                aria-label={player.paused ? copy.play : copy.pause}
                title={player.paused ? copy.play : copy.pause}
              >
                {player.busy ? <Loader2 size={16} className="animate-spin" /> : player.paused ? <Play size={16} className="translate-x-px" /> : <Pause size={16} />}
              </button>
              <button type="button" onClick={() => seekBy(30)} className="icon-btn h-8 w-8" title={copy.skipForward} aria-label={copy.skipForward}><FastForward size={15} /></button>
            </div>

            <div className="hidden shrink-0 items-center gap-1 lg:flex">
              <button type="button" onClick={() => setPlayer((state) => ({ ...state, muted: !state.muted }))} className="icon-btn h-8 w-8" title={player.muted ? copy.unmute : copy.mute} aria-label={player.muted ? copy.unmute : copy.mute}>
                {player.muted || player.volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={player.muted ? 0 : player.volume}
                onChange={(event) => setPlayer((state) => ({ ...state, volume: Number(event.target.value), muted: false }))}
                aria-label={copy.volume}
                className="h-1 w-20 cursor-pointer accent-brand"
              />
            </div>

            <button type="button" onClick={() => void download(playing.show, playing.episode)} disabled={downloading.includes(playing.episode.id)} className="icon-btn h-8 w-8 shrink-0" title={copy.download} aria-label={copy.download}>
              {downloading.includes(playing.episode.id) ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
            </button>
            <button type="button" onClick={() => setPlaying(null)} className="icon-btn h-8 w-8 shrink-0" title={copy.closePlayer} aria-label={copy.closePlayer}><X size={16} /></button>
          </div>
          {player.error ? <p className="px-4 pb-2 text-[10px] text-bad" dir="auto">{player.error}</p> : null}

          <audio
            ref={audioRef}
            preload="auto"
            className="hidden"
            onPlay={() => setPlayer((state) => ({ ...state, paused: false, busy: false }))}
            onPause={() => setPlayer((state) => ({ ...state, paused: true }))}
            onWaiting={() => setPlayer((state) => ({ ...state, busy: true }))}
            onCanPlay={() => setPlayer((state) => ({ ...state, busy: false }))}
            onPlaying={() => setPlayer((state) => ({ ...state, paused: false, busy: false }))}
            onTimeUpdate={(event) => {
              const current = event.currentTarget.currentTime
              setPlayer((state) => ({ ...state, current }))
            }}
            onLoadedMetadata={(event) => {
              const duration = event.currentTarget.duration
              setPlayer((state) => ({ ...state, duration: Number.isFinite(duration) ? duration : state.duration, busy: false }))
            }}
            onEnded={playNext}
            onVolumeChange={(event) => {
              const volume = event.currentTarget.volume
              const muted = event.currentTarget.muted
              setPlayer((state) => ({ ...state, volume, muted }))
            }}
            onError={() => {
              const audio = audioRef.current
              const src = audio?.getAttribute('src') || ''
              // Only the direct publisher URL can fall back; a failed relay must not loop.
              if (audio?.error && playing && src === playing.episode.audioUrl) void relayAudio()
            }}
          />
        </div>
      ) : null}
    </div>
  )
}

function ShowCard({ show, artwork, copy, downloading, episodes, episodesLoading, episodesError, playingId, paused, onVisible, onLoadEpisodes, onRetry, onPlay, onDownload }: {
  show: PodcastShow
  artwork: string
  copy: PodcastCopy
  downloading: string[]
  episodes: PodcastEpisode[]
  episodesLoading: boolean
  episodesError: string
  playingId?: string
  paused: boolean
  onVisible: () => void
  onLoadEpisodes: () => void
  onRetry: () => void
  onPlay: (episode: PodcastEpisode) => void
  onDownload: (episode: PodcastEpisode) => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [imageFailed, setImageFailed] = useState(false)
  useEffect(() => { setImageFailed(false) }, [artwork])
  useEffect(() => {
    const timer = window.setTimeout(onVisible, 120)
    return () => window.clearTimeout(timer)
  }, [])

  const toggle = (): void => {
    const next = !expanded
    setExpanded(next)
    if (next && !episodes.length && !episodesLoading && !episodesError) onLoadEpisodes()
  }

  return (
    <article className="overflow-hidden rounded-xl border border-line/70 bg-panel/45" onMouseEnter={onVisible}>
      <div className="flex items-center gap-3 p-3">
        {artwork && !imageFailed ? (
          <img src={artwork} alt="" className="h-14 w-14 shrink-0 rounded-lg bg-elev object-cover" loading="lazy" onError={() => setImageFailed(true)} />
        ) : (
          <div className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand"><Podcast size={22} /></div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13px] font-semibold" dir="auto">{show.title}</h2>
          <p className="truncate text-[10.5px] text-muted" dir="auto">{show.publisher}</p>
          <p className="mt-0.5 line-clamp-2 text-[10px] text-faint">{show.description}</p>
        </div>
        <button type="button" onClick={toggle} className="btn btn-soft h-8 shrink-0 px-2.5 text-[10px]">
          {episodes.length ? `${copy.episode} (${episodes.length})` : copy.episode}
        </button>
        {show.feedUrl ? (
          <button type="button" onClick={() => void window.pulse.openExternal(show.feedUrl)} className="icon-btn h-8 w-8 shrink-0" title={copy.openFeed} aria-label={copy.openFeed}><ExternalLink size={14} /></button>
        ) : null}
      </div>
      {expanded ? (
        <div className="border-t border-line/60 px-3 py-2">
          {!show.feedUrl ? (
            <p className="py-3 text-center text-[10.5px] text-faint" dir="auto">{copy.noFeed}</p>
          ) : episodesLoading && !episodes.length ? (
            <p className="flex items-center justify-center gap-2 py-3 text-[10.5px] text-faint">
              <Loader2 size={13} className="animate-spin" />
              {copy.loadingEpisodes}
            </p>
          ) : episodesError ? (
            <div className="flex flex-wrap items-center justify-center gap-2 py-3">
              <p className="text-[10.5px] text-bad" dir="auto">{episodesError}</p>
              <button type="button" onClick={onRetry} className="btn btn-soft h-7 shrink-0 px-2 text-[9.5px]">{copy.retry}</button>
            </div>
          ) : episodes.length ? (
            <div className="space-y-1.5">
              {episodes.map((episode) => {
                const isCurrent = playingId === episode.id
                return (
                  <div key={episode.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-elev/50">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium" dir="auto">{episode.title}</div>
                      <div className="truncate text-[9.5px] text-faint">{formatDate(episode.publishedAt)}{episode.duration ? ` · ${formatTime(episode.duration)}` : ''}</div>
                    </div>
                    <button type="button" onClick={() => onPlay(episode)} className="btn btn-soft h-7 shrink-0 px-2 text-[9.5px]">
                      {isCurrent && !paused ? <Pause size={12} /> : <Play size={12} />}
                      {isCurrent && !paused ? copy.pause : copy.play}
                    </button>
                    <button type="button" onClick={() => onDownload(episode)} disabled={downloading.includes(episode.id)} className="btn btn-primary h-7 shrink-0 px-2 text-[9.5px]">
                      {downloading.includes(episode.id) ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                      {copy.download}
                    </button>
                  </div>
                )
              })}
            </div>
          ) : <p className="py-3 text-center text-[10.5px] text-faint">{copy.noEpisodes}</p>}
        </div>
      ) : null}
    </article>
  )
}

function friendlyPodcastError(error: unknown, fallback: string): string {
  const message = cleanIpcError(error, fallback)
  // Network failures are not useful in the UI, especially in non-English
  // locales. Keep specific publisher/status messages, localize the rest.
  return /fetch failed|network|timed out|timeout|ECONN|ENOTFOUND|Castbox|Apple podcast|RSS request failed|RSS feed/i.test(message)
    ? fallback
    : message
}

function safeName(value: string): string {
  return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100)
}

function extension(url: string): string {
  try {
    const ext = new URL(url).pathname.match(/\.(mp3|m4a|m4b|aac|ogg|opus|wav|flac)(?:$|\/)/i)?.[1]
    return ext ? `.${ext.toLowerCase()}` : '.mp3'
  } catch {
    return '.mp3'
  }
}

function formatDate(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 16)
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatTime(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0:00'
  const seconds = Math.floor(value % 60)
  const minutes = Math.floor((value / 60) % 60)
  const hours = Math.floor(value / 3600)
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`
}
