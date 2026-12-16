import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bell,
  BellRing,
  Captions,
  Download,
  ExternalLink,
  FastForward,
  Heart,
  Info,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Podcast,
  Rewind,
  Search,
  Users,
  Volume2,
  VolumeX,
  X
} from 'lucide-react'
import type {
  PodcastChapter,
  PodcastEpisode,
  PodcastFeed,
  PodcastFunding,
  PodcastPerson,
  PodcastSearchResult,
  PodcastShow,
  PodcastSubscription,
  PodcastTranscript,
  PodcastTranscriptResult
} from '@shared/types'
import { useApp } from '../state'
import { cleanIpcError } from '../lib/format'
import { mediaUrl } from '../media'
import { Modal } from './Modal'

/** Playback goes through the counted media scheme instead of the publisher URL. */
const episodeSource = (episode: PodcastEpisode): string =>
  mediaUrl({
    url: episode.audioUrl,
    id: `inline:podcast:${episode.id}`,
    name: episode.title,
    kind: 'podcast',
    category: 'audio'
  })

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
  details: string
  episodeDetails: string
  showNotes: string
  chapters: string
  transcripts: string
  people: string
  support: string
  podcastTwo: string
  seasonEpisode: string
  episodeTypeTrailer: string
  episodeTypeBonus: string
  loadingExtras: string
  chaptersError: string
  transcriptsError: string
  transcriptEmpty: string
  noChapters: string
  noTranscripts: string
  back: string
  playFromHere: string
  openTranscript: string
  filterEpisodes: string
  newestFirst: string
  oldestFirst: string
  noMatchingEpisodes: string
  subscribe: string
  subscribed: string
  unsubscribe: string
  mySubscriptions: string
  autoHint: string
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
  const [feedsById, setFeedsById] = useState<Record<string, PodcastFeed>>({})
  const [episodeStatus, setEpisodeStatus] = useState<Record<string, EpisodeStatus>>({})
  const [playing, setPlaying] = useState<{ show: PodcastShow; episode: PodcastEpisode } | null>(null)
  const [detail, setDetail] = useState<{ show: PodcastShow; episode: PodcastEpisode } | null>(null)
  const [player, setPlayer] = useState<PlayerState>(initialPlayer)
  const audioRef = useRef<HTMLAudioElement>(null)
  const searchSequence = useRef(0)
  const relayTried = useRef('')
  const playingIdRef = useRef('')
  const pendingSeek = useRef<number | null>(null)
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
    audio.src = episodeSource(playing.episode)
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
    if (!force && feedsById[show.id]) return
    episodeRequests.current.add(show.id)
    setEpisodeStatus((current) => ({ ...current, [show.id]: { loading: true, error: '' } }))
    try {
      const feed = await window.pulse.podcastEpisodes(show.feedUrl, show.id, show.imageUrl)
      setFeedsById((current) => ({ ...current, [show.id]: feed }))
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

  const subscriptions: PodcastSubscription[] = settings.podcastSubscriptions || []

  const removeSubscription = async (id: string): Promise<void> => {
    try {
      await window.pulse.updatePodcastSubscriptions(subscriptions.filter((item) => item.id !== id))
      pushToast('info', copy.unsubscribe)
    } catch (err) {
      pushToast('error', cleanIpcError(err, copy.downloadError))
    }
  }

  const toggleSubscription = async (show: PodcastShow): Promise<void> => {
    if (!show.feedUrl) return
    const existing = subscriptions.find((item) => item.feedUrl === show.feedUrl)
    if (existing) {
      await removeSubscription(existing.id)
      return
    }
    try {
      await window.pulse.updatePodcastSubscriptions([
        ...subscriptions,
        {
          id: show.id || show.feedUrl,
          feedUrl: show.feedUrl,
          showTitle: show.title,
          publisher: show.publisher || undefined,
          imageUrl: show.imageUrl || undefined,
          enabled: true,
          intervalMinutes: 60,
          knownIds: [],
          primed: false
        }
      ])
      pushToast('success', copy.subscribed)
    } catch (err) {
      pushToast('error', cleanIpcError(err, copy.downloadError))
    }
  }

  const relayAudio = async (): Promise<void> => {
    const audio = audioRef.current
    if (!playing || !audio || playingIdRef.current !== playing.episode.id || relayTried.current === playing.episode.id) return
    const episodeId = playing.episode.id
    relayTried.current = episodeId
    setPlayer((state) => ({ ...state, busy: true, error: '' }))
    try {
      const { data } = await window.pulse.podcastAudioPreview(playing.episode.audioUrl, {
        id: playing.episode.id,
        title: playing.episode.title
      })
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
        audio.src = episodeSource(playing.episode)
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

  const seekTo = (seconds: number): void => {
    const audio = audioRef.current
    if (!audio) return
    const duration = Number.isFinite(audio.duration) ? audio.duration : undefined
    const target = Math.max(0, duration ? Math.min(seconds, Math.max(0, duration - 0.25)) : seconds)
    audio.currentTime = target
    setPlayer((state) => ({ ...state, current: target, error: '' }))
    if (audio.paused) void audio.play().catch(() => { /* The normal play button retries the relay. */ })
  }

  const playEpisode = (show: PodcastShow, episode: PodcastEpisode, startAt?: number): void => {
    if (playing?.episode.id === episode.id) {
      if (startAt != null) seekTo(startAt)
      else togglePlayback()
      return
    }
    pendingSeek.current = startAt ?? null
    // Keep the lazily loaded episode list with the show so "next episode" works.
    setPlaying({
      show: { ...show, episodes: feedsById[show.id]?.episodes || show.episodes },
      episode
    })
  }

  const playFrom = (show: PodcastShow, episode: PodcastEpisode, seconds: number): void => {
    if (playing?.episode.id === episode.id) seekTo(seconds)
    else playEpisode(show, episode, seconds)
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
    if (next) {
      pendingSeek.current = null
      setPlaying({ show: playing.show, episode: next })
    } else {
      setPlayer((state) => ({ ...state, paused: true }))
    }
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
        {subscriptions.length ? (
          <div className="mb-3 rounded-xl border border-line/60 bg-elev/20 p-3">
            <div className="flex items-center gap-2 text-[11px] font-semibold">
              <BellRing size={13} className="text-brand" />
              <span>{copy.mySubscriptions}</span>
              <span className="font-normal text-faint" dir="auto">{copy.autoHint}</span>
            </div>
            <div className="mt-2 space-y-1.5">
              {subscriptions.map((sub) => (
                <div key={sub.id} className="flex items-center gap-2 text-[10.5px]">
                  <span className="min-w-0 flex-1 truncate" dir="auto">{sub.showTitle}</span>
                  <span className="shrink-0 tabular-nums text-faint" dir="ltr">{sub.intervalMinutes}m</span>
                  <button type="button" onClick={() => void removeSubscription(sub.id)} className="icon-btn h-6 w-6 shrink-0 text-bad" title={copy.unsubscribe} aria-label={copy.unsubscribe}><X size={12} /></button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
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
                feed={feedsById[show.id]}
                episodes={feedsById[show.id]?.episodes || []}
                episodesLoading={Boolean(status?.loading)}
                episodesError={status?.error || ''}
                playingId={playing?.episode.id}
                paused={player.paused}
                onVisible={() => void loadArtwork(show)}
                onLoadEpisodes={() => void loadEpisodes(show)}
                onRetry={() => void loadEpisodes(show, true)}
                onPlay={(episode) => playEpisode(show, episode)}
                onDownload={(episode) => void download(show, episode)}
                onDetails={(episode) => setDetail({ show, episode })}
                subscribed={subscriptions.some((item) => item.feedUrl === show.feedUrl)}
                onToggleSubscribe={() => void toggleSubscription(show)}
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

            <button type="button" onClick={() => setDetail({ show: playing.show, episode: playing.episode })} className="icon-btn h-8 w-8 shrink-0" title={copy.details} aria-label={copy.details}>
              <Info size={15} />
            </button>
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
              const audio = event.currentTarget
              const duration = audio.duration
              const target = pendingSeek.current
              pendingSeek.current = null
              if (target != null) {
                const safe = Number.isFinite(duration)
                  ? Math.min(target, Math.max(0, duration - 0.25))
                  : target
                audio.currentTime = safe
                setPlayer((state) => ({ ...state, current: safe, duration: Number.isFinite(duration) ? duration : state.duration, busy: false }))
              } else {
                setPlayer((state) => ({ ...state, duration: Number.isFinite(duration) ? duration : state.duration, busy: false }))
              }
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
              // The counted media scheme can fall back to the relay; a data URL cannot.
              if (audio?.error && playing && src.startsWith('pulse-media:')) void relayAudio()
            }}
          />
        </div>
      ) : null}

      {detail ? (
        <EpisodeDetailModal
          key={detail.episode.id}
          open
          show={detail.show}
          episode={detail.episode}
          feed={feedsById[detail.show.id]}
          artwork={artworks[detail.show.id] || detail.episode.imageUrl || detail.show.imageUrl}
          copy={copy}
          playingId={playing?.episode.id}
          paused={player.paused}
          current={player.current}
          downloading={downloading.includes(detail.episode.id)}
          onClose={() => setDetail(null)}
          onPlay={() => playEpisode(detail.show, detail.episode)}
          onSeek={(seconds) => playFrom(detail.show, detail.episode, seconds)}
          onDownload={() => void download(detail.show, detail.episode)}
        />
      ) : null}
    </div>
  )
}

function ShowCard({ show, artwork, copy, downloading, feed, episodes, episodesLoading, episodesError, playingId, paused, subscribed, onToggleSubscribe, onVisible, onLoadEpisodes, onRetry, onPlay, onDownload, onDetails }: {
  show: PodcastShow
  artwork: string
  copy: PodcastCopy
  downloading: string[]
  feed?: PodcastFeed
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
  onDetails: (episode: PodcastEpisode) => void
  subscribed: boolean
  onToggleSubscribe: () => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [imageFailed, setImageFailed] = useState(false)
  const [filter, setFilter] = useState('')
  const [oldestFirst, setOldestFirst] = useState(false)
  const visibleEpisodes = (() => {
    const needle = filter.trim().toLocaleLowerCase()
    const matches = needle
      ? episodes.filter((episode) => `${episode.title} ${episode.description}`.toLocaleLowerCase().includes(needle))
      : episodes
    return oldestFirst ? [...matches].reverse() : matches
  })()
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
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate text-[10.5px] text-muted" dir="auto">{show.publisher}</p>
            {hasPodcastTwo(feed) ? (
              <span className="shrink-0 rounded-full bg-brand/10 px-1.5 py-0.5 text-[8px] font-semibold text-brand">
                {copy.podcastTwo}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 line-clamp-2 text-[10px] text-faint">{show.description}</p>
        </div>
        <button type="button" onClick={toggle} className="btn btn-soft h-8 shrink-0 px-2.5 text-[10px]">
          {episodes.length ? `${copy.episode} (${episodes.length})` : copy.episode}
        </button>
        {show.feedUrl ? (
          <button type="button" onClick={onToggleSubscribe} className={`icon-btn h-8 w-8 shrink-0 ${subscribed ? 'text-brand' : ''}`} title={subscribed ? copy.subscribed : copy.subscribe} aria-label={subscribed ? copy.subscribed : copy.subscribe} aria-pressed={subscribed}>
            {subscribed ? <BellRing size={14} /> : <Bell size={14} />}
          </button>
        ) : null}
        {feed?.funding?.length ? (
          <button type="button" onClick={() => void window.pulse.openExternal(feed.funding![0].url)} className="icon-btn h-8 w-8 shrink-0 text-brand" title={feed.funding[0].message || copy.support} aria-label={copy.support}><Heart size={14} /></button>
        ) : null}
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
              <div className="flex items-center gap-2 pb-1">
                <input
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder={copy.filterEpisodes}
                  aria-label={copy.filterEpisodes}
                  className="input h-7 min-w-0 flex-1 px-2 text-[10.5px]"
                  dir="auto"
                />
                <button type="button" onClick={() => setOldestFirst((value) => !value)} className="btn btn-soft h-7 shrink-0 px-2 text-[9.5px]">
                  {oldestFirst ? copy.newestFirst : copy.oldestFirst}
                </button>
              </div>
              {visibleEpisodes.length === 0 ? <p className="py-3 text-center text-[10.5px] text-faint">{copy.noMatchingEpisodes}</p> : null}
              {visibleEpisodes.map((episode) => {
                const isCurrent = playingId === episode.id
                const numberLabel = episode.seasonNumber != null && episode.episodeNumber != null
                  ? copy.seasonEpisode.replace('{season}', String(episode.seasonNumber)).replace('{episode}', String(episode.episodeNumber))
                  : episode.episodeNumber != null
                    ? `E${episode.episodeNumber}`
                    : ''
                const typeLabel = episode.episodeType === 'trailer'
                  ? copy.episodeTypeTrailer
                  : episode.episodeType === 'bonus'
                    ? copy.episodeTypeBonus
                    : ''
                const extras = Boolean(episode.transcripts?.length || episode.chaptersUrl || episode.persons?.length || episode.funding?.length)
                return (
                  <div key={episode.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-elev/50">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium" dir="auto">{episode.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[9.5px] text-faint">
                        <span className="truncate">{formatDate(episode.publishedAt)}{episode.duration ? ` · ${formatTime(episode.duration)}` : ''}</span>
                        {numberLabel ? <span className="rounded bg-elev2 px-1 py-0.5 font-medium">{numberLabel}</span> : null}
                        {typeLabel ? <span className="text-brand">{typeLabel}</span> : null}
                        {extras ? <span className="rounded-full bg-brand/10 px-1.5 py-0.5 text-[8px] font-semibold text-brand">{copy.podcastTwo}</span> : null}
                      </div>
                    </div>
                    <button type="button" onClick={() => onDetails(episode)} className="icon-btn h-7 w-7 shrink-0" title={copy.details} aria-label={copy.details}>
                      <Info size={13} />
                    </button>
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

function EpisodeDetailModal({ open, onClose, show, episode, feed, artwork, copy, playingId, paused, current, downloading, onPlay, onSeek, onDownload }: {
  open: boolean
  onClose: () => void
  show: PodcastShow
  episode: PodcastEpisode
  feed?: PodcastFeed
  artwork: string
  copy: PodcastCopy
  playingId?: string
  paused: boolean
  current: number
  downloading: boolean
  onPlay: () => void
  onSeek: (seconds: number) => void
  onDownload: () => void
}): React.JSX.Element {
  const [chapters, setChapters] = useState<PodcastChapter[]>([])
  const [chaptersLoading, setChaptersLoading] = useState(Boolean(episode.chaptersUrl))
  const [chaptersError, setChaptersError] = useState('')
  const [activeTranscript, setActiveTranscript] = useState<PodcastTranscript | null>(null)
  const [transcript, setTranscript] = useState<PodcastTranscriptResult | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [transcriptError, setTranscriptError] = useState('')
  const transcriptRequest = useRef(0)

  useEffect(() => {
    if (!episode.chaptersUrl) return
    let cancelled = false
    setChaptersLoading(true)
    setChaptersError('')
    window.pulse.podcastChapters(episode.chaptersUrl, episode.chaptersType)
      .then((items) => { if (!cancelled) setChapters(items) })
      .catch((error) => {
        if (!cancelled) setChaptersError(friendlyPodcastError(error, copy.chaptersError))
      })
      .finally(() => { if (!cancelled) setChaptersLoading(false) })
    return () => { cancelled = true }
  }, [episode.chaptersUrl, episode.chaptersType, copy.chaptersError])

  const openTranscript = async (source: PodcastTranscript): Promise<void> => {
    const request = ++transcriptRequest.current
    setActiveTranscript(source)
    setTranscript(null)
    setTranscriptError('')
    setTranscriptLoading(true)
    try {
      const result = await window.pulse.podcastTranscript(source.url, source.type)
      if (request === transcriptRequest.current) setTranscript(result)
    } catch (error) {
      if (request === transcriptRequest.current) {
        setTranscriptError(friendlyPodcastError(error, copy.transcriptsError))
      }
    } finally {
      if (request === transcriptRequest.current) setTranscriptLoading(false)
    }
  }

  const closeTranscript = (): void => {
    transcriptRequest.current++
    setActiveTranscript(null)
    setTranscript(null)
    setTranscriptError('')
    setTranscriptLoading(false)
  }

  const isCurrent = playingId === episode.id
  const numberLabel = episode.seasonNumber != null && episode.episodeNumber != null
    ? copy.seasonEpisode.replace('{season}', String(episode.seasonNumber)).replace('{episode}', String(episode.episodeNumber))
    : episode.episodeNumber != null
      ? `E${episode.episodeNumber}`
      : ''
  const typeLabel = episode.episodeType === 'trailer'
    ? copy.episodeTypeTrailer
    : episode.episodeType === 'bonus'
      ? copy.episodeTypeBonus
      : ''
  const persons = mergePersons(feed, episode)
  const funding = mergeFunding(feed, episode)
  const transcripts = episode.transcripts || []
  let activeChapterStart = -1
  if (isCurrent) {
    for (const chapter of chapters) {
      if (chapter.startTime <= current + 0.5) activeChapterStart = chapter.startTime
    }
  }
  let activeCueStart = -1
  if (isCurrent && transcript?.cues.length) {
    for (const cue of transcript.cues) {
      if (cue.start <= current + 0.5) activeCueStart = cue.start
    }
  }

  return (
    <Modal open={open} onClose={onClose} width={760} className="flex max-h-[90vh] flex-col" label={copy.episodeDetails}>
      <div className="flex shrink-0 items-start gap-3 border-b border-line/70 p-5 pe-12">
        {artwork ? (
          <img src={artwork} alt="" className="h-16 w-16 shrink-0 rounded-xl bg-elev object-cover shadow-sm" />
        ) : (
          <div className="grid h-16 w-16 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand"><Podcast size={26} /></div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {hasEpisodeExtras(episode) ? (
              <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[8.5px] font-semibold text-brand">{copy.podcastTwo}</span>
            ) : null}
            {numberLabel ? <span className="rounded bg-elev2 px-1.5 py-0.5 text-[9px] font-medium text-muted">{numberLabel}</span> : null}
            {typeLabel ? <span className="rounded-full bg-warn/10 px-2 py-0.5 text-[8.5px] font-semibold text-warn">{typeLabel}</span> : null}
          </div>
          <h2 className="mt-1 text-[14px] font-bold leading-snug" dir="auto">{episode.title}</h2>
          <p className="mt-1 truncate text-[10.5px] text-muted" dir="auto">
            {show.title}{episode.publishedAt ? ` · ${formatDate(episode.publishedAt)}` : ''}{episode.duration ? ` · ${formatTime(episode.duration)}` : ''}
          </p>
        </div>
      </div>

      <div className="scroll-y min-h-0 flex-1 p-5">
        {activeTranscript ? (
          <div>
            <button type="button" onClick={closeTranscript} className="btn btn-ghost h-8 gap-1.5 px-2.5 text-[11px]">
              <ArrowLeft size={13} />
              {copy.back}
            </button>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[12px] font-semibold"><Captions size={14} className="text-brand" />{copy.transcripts}</h3>
              <span className="text-[9.5px] text-faint" dir="ltr">{transcriptLabel(activeTranscript)}</span>
            </div>
            {transcriptLoading ? (
              <p className="flex items-center justify-center gap-2 py-10 text-[11px] text-faint">
                <Loader2 size={14} className="animate-spin" />{copy.loadingExtras}
              </p>
            ) : transcriptError ? (
              <p className="py-8 text-center text-[11px] text-bad" dir="auto">{transcriptError}</p>
            ) : transcript?.cues.length ? (
              <div className="mt-3 space-y-1">
                {transcript.cues.map((cue, index) => (
                  <button
                    key={`${cue.start}-${index}`}
                    type="button"
                    onClick={() => onSeek(cue.start)}
                    title={copy.playFromHere}
                    className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start transition hover:bg-elev/60 ${cue.start === activeCueStart ? 'bg-brand/10' : ''}`}
                  >
                    <span className={`mt-0.5 w-12 shrink-0 text-[9px] tabular-nums ${cue.start === activeCueStart ? 'text-brand' : 'text-faint'}`} dir="ltr">{formatTime(cue.start)}</span>
                    <span className="min-w-0 text-[11px] leading-relaxed text-muted" dir="auto">
                      {cue.speaker ? <b className="font-semibold text-ink">{cue.speaker}: </b> : null}
                      {cue.text}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-3 whitespace-pre-wrap text-[11.5px] leading-relaxed text-muted" dir="auto">
                {transcript?.text || copy.transcriptEmpty}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={onPlay} className="btn btn-primary h-9 gap-1.5 px-3 text-[12px]">
                {isCurrent && !paused ? <Pause size={14} /> : <Play size={14} />}
                {isCurrent && !paused ? copy.pause : copy.play}
              </button>
              <button type="button" onClick={onDownload} disabled={downloading} className="btn btn-soft h-9 gap-1.5 px-3 text-[12px]">
                {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                {copy.download}
              </button>
            </div>

            {episode.description ? (
              <section>
                <h3 className="mb-1.5 text-[11px] font-semibold text-muted">{copy.showNotes}</h3>
                <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-muted" dir="auto">{episode.description}</p>
              </section>
            ) : null}

            {episode.chaptersUrl ? (
              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                  <ListMusic size={13} className="text-brand" />{copy.chapters}
                  {chapters.length ? <span className="font-normal text-faint">({chapters.length})</span> : null}
                </h3>
                {chaptersLoading ? (
                  <p className="flex items-center gap-2 py-2 text-[10.5px] text-faint"><Loader2 size={12} className="animate-spin" />{copy.loadingExtras}</p>
                ) : chaptersError ? (
                  <p className="py-1 text-[10.5px] text-bad" dir="auto">{chaptersError}</p>
                ) : chapters.length ? (
                  <div className="scroll-y max-h-64 space-y-0.5 rounded-xl border border-line/60 p-1.5">
                    {chapters.map((chapter, index) => (
                      <button
                        key={`${chapter.startTime}-${index}`}
                        type="button"
                        onClick={() => onSeek(chapter.startTime)}
                        title={copy.playFromHere}
                        className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start transition hover:bg-elev/60 ${chapter.startTime === activeChapterStart ? 'bg-brand/10 text-brand' : ''}`}
                      >
                        <span className="mt-0.5 w-12 shrink-0 text-[9px] tabular-nums" dir="ltr">{formatTime(chapter.startTime)}</span>
                        <span className="min-w-0 text-[11px] leading-snug" dir="auto">{chapter.title}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10.5px] text-faint">{copy.noChapters}</p>
                )}
              </section>
            ) : null}

            {transcripts.length ? (
              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                  <Captions size={13} className="text-brand" />{copy.transcripts}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {transcripts.map((source) => (
                    <button
                      key={source.url}
                      type="button"
                      onClick={() => void openTranscript(source)}
                      title={copy.openTranscript}
                      className="btn btn-soft h-8 gap-1.5 px-2.5 text-[10px]"
                    >
                      <Captions size={12} />
                      {transcriptLabel(source)}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {persons.length ? (
              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                  <Users size={13} className="text-brand" />{copy.people}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {persons.map((person) => {
                    const label = (
                      <>
                        <span className="font-medium">{person.name}</span>
                        {person.role ? <span className="text-faint"> · {person.role}</span> : null}
                      </>
                    )
                    return person.href ? (
                      <button
                        key={`${person.name}-${person.role || ''}`}
                        type="button"
                        onClick={() => void window.pulse.openExternal(person.href!)}
                        className="inline-flex items-center gap-1 rounded-full border border-line2 bg-elev2/50 px-2.5 py-1 text-[10px] text-muted transition hover:text-ink"
                      >
                        {label}
                        <ExternalLink size={10} />
                      </button>
                    ) : (
                      <span key={`${person.name}-${person.role || ''}`} className="inline-flex items-center rounded-full border border-line2 bg-elev2/50 px-2.5 py-1 text-[10px] text-muted">
                        {label}
                      </span>
                    )
                  })}
                </div>
              </section>
            ) : null}

            {funding.length ? (
              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                  <Heart size={13} className="text-brand" />{copy.support}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {funding.map((item) => (
                    <button
                      key={item.url}
                      type="button"
                      onClick={() => void window.pulse.openExternal(item.url)}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line2 bg-elev2/50 px-2.5 py-1 text-[10px] text-muted transition hover:text-ink"
                      title={item.url}
                    >
                      <Heart size={10} className="shrink-0 text-brand" />
                      <span className="truncate" dir="auto">{item.message || new URL(item.url).hostname}</span>
                      <ExternalLink size={10} className="shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </div>
    </Modal>
  )
}

function transcriptLabel(source: PodcastTranscript): string {
  const mime = source.type.toLowerCase()
  const type = mime.includes('vtt')
    ? 'WebVTT'
    : mime.includes('srt') || mime.includes('subrip')
      ? 'SRT'
      : mime.includes('json')
        ? 'JSON'
        : mime.includes('html')
          ? 'HTML'
          : 'TXT'
  return [source.language?.toUpperCase(), type].filter(Boolean).join(' · ')
}

function hasEpisodeExtras(episode: PodcastEpisode): boolean {
  return Boolean(
    episode.seasonNumber != null ||
    episode.episodeNumber != null ||
    episode.episodeType ||
    episode.transcripts?.length ||
    episode.chaptersUrl ||
    episode.persons?.length ||
    episode.funding?.length
  )
}

function hasPodcastTwo(feed?: PodcastFeed): boolean {
  return Boolean(
    feed &&
    (feed.podcastGuid ||
      feed.funding.length ||
      feed.persons.length ||
      feed.episodes.some(hasEpisodeExtras))
  )
}

function mergePersons(feed?: PodcastFeed, episode?: PodcastEpisode): PodcastPerson[] {
  const seen = new Set<string>()
  return [...(episode?.persons || []), ...(feed?.persons || [])].filter((person) => {
    const key = `${person.name.toLocaleLowerCase()}|${person.role || ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function mergeFunding(feed?: PodcastFeed, episode?: PodcastEpisode): PodcastFunding[] {
  const seen = new Set<string>()
  return [...(episode?.funding || []), ...(feed?.funding || [])].filter((item) => {
    if (seen.has(item.url)) return false
    seen.add(item.url)
    return true
  })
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
