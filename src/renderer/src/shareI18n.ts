import type { Lang } from './i18n'

/**
 * Copy for Pulse Share (LocalSend-compatible LAN transfer). Kept separate from
 * the main dictionary so the feature can evolve without editing four large
 * locale objects, same pattern as queueI18n.
 */
export interface ShareCopy {
  title: string
  subtitle: string
  thisDevice: string
  deviceName: string
  saveName: string
  listening: string
  notRunning: string
  nearby: string
  refresh: string
  noDevices: string
  noDevicesHint: string
  chooseFiles: string
  dropHint: string
  selectedFiles: string
  clearFiles: string
  sendHint: string
  pickFilesFirst: string
  manualIp: string
  manualIpPlaceholder: string
  addDevice: string
  deviceFound: string
  deviceNotFound: string
  transfers: string
  noTransfers: string
  history: string
  noHistory: string
  openFolder: string
  open: string
  remove: string
  cancel: string
  preparing: string
  waiting: string
  transferring: string
  receiving: string
  statusCompleted: string
  statusFailed: string
  statusRejected: string
  statusCanceled: string
  incomingTitle: string
  incomingFrom: string
  accept: string
  reject: string
  totalSize: string
  sendTo: string
}

const en: ShareCopy = {
  title: 'Pulse Share',
  subtitle: 'Send files to nearby devices on your local network. No internet, no account.',
  thisDevice: 'This device',
  deviceName: 'Device name',
  saveName: 'Save',
  listening: 'Listening on port {port}',
  notRunning: 'Share service is not running (port 53317 is busy).',
  nearby: 'Nearby devices',
  refresh: 'Refresh',
  noDevices: 'No devices found yet',
  noDevicesHint: 'Open Pulse Share on the other device and keep both on the same Wi-Fi network.',
  chooseFiles: 'Choose files',
  dropHint: 'Drop files here, or choose files to send.',
  selectedFiles: 'Files to send',
  clearFiles: 'Clear',
  sendHint: 'Tap a device below to send the selected files to it.',
  pickFilesFirst: 'Choose at least one file first.',
  manualIp: 'Connect by IP address',
  manualIpPlaceholder: '192.168.1.20',
  addDevice: 'Add',
  deviceFound: 'Device added.',
  deviceNotFound: 'No device answered at that address.',
  transfers: 'In progress',
  noTransfers: 'Nothing is being transferred right now.',
  history: 'History',
  noHistory: 'No transfers yet.',
  openFolder: 'Open received folder',
  open: 'Open',
  remove: 'Remove',
  cancel: 'Cancel',
  preparing: 'Preparing…',
  waiting: 'Waiting for the other device…',
  transferring: 'Sending…',
  receiving: 'Receiving…',
  statusCompleted: 'Completed',
  statusFailed: 'Failed',
  statusRejected: 'Rejected',
  statusCanceled: 'Canceled',
  incomingTitle: 'Incoming files',
  incomingFrom: '{name} wants to send you:',
  accept: 'Accept',
  reject: 'Reject',
  totalSize: 'Total size',
  sendTo: 'Send to {name}'
}

const fa: ShareCopy = {
  title: 'اشتراک‌گذاری پالس',
  subtitle: 'ارسال فایل به دستگاه‌های نزدیک روی شبکهٔ محلی. بدون اینترنت و بدون حساب کاربری.',
  thisDevice: 'این دستگاه',
  deviceName: 'نام دستگاه',
  saveName: 'ذخیره',
  listening: 'در حال گوش‌دادن روی پورت {port}',
  notRunning: 'سرویس اشتراک‌گذاری فعال نیست (پورت 53317 مشغول است).',
  nearby: 'دستگاه‌های نزدیک',
  refresh: 'تازه‌سازی',
  noDevices: 'هنوز دستگاهی پیدا نشده',
  noDevicesHint: 'اشتراک‌گذاری پالس را روی دستگاه دیگر باز کن و هر دو را به یک شبکهٔ وای‌فای وصل نگه دار.',
  chooseFiles: 'انتخاب فایل',
  dropHint: 'فایل‌ها را اینجا رها کن، یا فایل‌هایی برای ارسال انتخاب کن.',
  selectedFiles: 'فایل‌های ارسالی',
  clearFiles: 'پاک‌کردن',
  sendHint: 'برای ارسال فایل‌های انتخاب‌شده، روی یک دستگاه در پایین بزن.',
  pickFilesFirst: 'اول دست‌کم یک فایل انتخاب کن.',
  manualIp: 'اتصال با آدرس IP',
  manualIpPlaceholder: '192.168.1.20',
  addDevice: 'افزودن',
  deviceFound: 'دستگاه اضافه شد.',
  deviceNotFound: 'دستگاهی به آن آدرس پاسخ نداد.',
  transfers: 'در حال انجام',
  noTransfers: 'در حال حاضر انتقالی در جریان نیست.',
  history: 'سابقه',
  noHistory: 'هنوز انتقالی انجام نشده است.',
  openFolder: 'بازکردن پوشهٔ دریافتی‌ها',
  open: 'بازکردن',
  remove: 'حذف',
  cancel: 'لغو',
  preparing: 'در حال آماده‌سازی…',
  waiting: 'در انتظار پاسخ دستگاه دیگر…',
  transferring: 'در حال ارسال…',
  receiving: 'در حال دریافت…',
  statusCompleted: 'کامل شد',
  statusFailed: 'ناموفق',
  statusRejected: 'رد شد',
  statusCanceled: 'لغو شد',
  incomingTitle: 'فایل‌های ورودی',
  incomingFrom: '{name} می‌خواهد برایت بفرستد:',
  accept: 'پذیرفتن',
  reject: 'ردکردن',
  totalSize: 'حجم کل',
  sendTo: 'ارسال به {name}'
}

const ja: ShareCopy = {
  title: 'Pulse共有',
  subtitle: 'ローカルネットワーク上の近くのデバイスにファイルを送ります。インターネットもアカウントも不要です。',
  thisDevice: 'このデバイス',
  deviceName: 'デバイス名',
  saveName: '保存',
  listening: 'ポート {port} で待機中',
  notRunning: '共有サービスが動作していません（ポート 53317 が使用中）。',
  nearby: '近くのデバイス',
  refresh: '更新',
  noDevices: 'まだデバイスが見つかりません',
  noDevicesHint: '相手のデバイスで Pulse共有を開き、両方を同じ Wi-Fi ネットワークに接続してください。',
  chooseFiles: 'ファイルを選択',
  dropHint: 'ここにファイルをドロップするか、送信するファイルを選択してください。',
  selectedFiles: '送信するファイル',
  clearFiles: 'クリア',
  sendHint: '選択したファイルを送るには、下のデバイスをタップしてください。',
  pickFilesFirst: '先に少なくとも1つのファイルを選択してください。',
  manualIp: 'IPアドレスで接続',
  manualIpPlaceholder: '192.168.1.20',
  addDevice: '追加',
  deviceFound: 'デバイスを追加しました。',
  deviceNotFound: 'そのアドレスのデバイスから応答がありませんでした。',
  transfers: '転送中',
  noTransfers: '現在、転送中のファイルはありません。',
  history: '履歴',
  noHistory: 'まだ転送はありません。',
  openFolder: '受信フォルダーを開く',
  open: '開く',
  remove: '削除',
  cancel: 'キャンセル',
  preparing: '準備中…',
  waiting: '相手のデバイスの応答を待っています…',
  transferring: '送信中…',
  receiving: '受信中…',
  statusCompleted: '完了',
  statusFailed: '失敗',
  statusRejected: '拒否されました',
  statusCanceled: 'キャンセル済み',
  incomingTitle: '受信ファイル',
  incomingFrom: '{name} が送信しようとしています：',
  accept: '承諾',
  reject: '拒否',
  totalSize: '合計サイズ',
  sendTo: '{name} に送信'
}

const ru: ShareCopy = {
  title: 'Pulse-обмен',
  subtitle: 'Отправка файлов на ближайшие устройства в локальной сети. Без интернета и аккаунта.',
  thisDevice: 'Это устройство',
  deviceName: 'Имя устройства',
  saveName: 'Сохранить',
  listening: 'Слушается порт {port}',
  notRunning: 'Служба обмена не запущена (порт 53317 занят).',
  nearby: 'Устройства рядом',
  refresh: 'Обновить',
  noDevices: 'Устройства пока не найдены',
  noDevicesHint: 'Откройте Pulse-обмен на другом устройстве и подключите оба к одной Wi-Fi сети.',
  chooseFiles: 'Выбрать файлы',
  dropHint: 'Перетащите файлы сюда или выберите файлы для отправки.',
  selectedFiles: 'Файлы для отправки',
  clearFiles: 'Очистить',
  sendHint: 'Нажмите на устройство ниже, чтобы отправить ему выбранные файлы.',
  pickFilesFirst: 'Сначала выберите хотя бы один файл.',
  manualIp: 'Подключение по IP-адресу',
  manualIpPlaceholder: '192.168.1.20',
  addDevice: 'Добавить',
  deviceFound: 'Устройство добавлено.',
  deviceNotFound: 'Устройство по этому адресу не ответило.',
  transfers: 'В процессе',
  noTransfers: 'Сейчас ничего не передаётся.',
  history: 'История',
  noHistory: 'Передач ещё не было.',
  openFolder: 'Открыть папку полученных',
  open: 'Открыть',
  remove: 'Убрать',
  cancel: 'Отмена',
  preparing: 'Подготовка…',
  waiting: 'Ожидание ответа другого устройства…',
  transferring: 'Отправка…',
  receiving: 'Получение…',
  statusCompleted: 'Завершено',
  statusFailed: 'Ошибка',
  statusRejected: 'Отклонено',
  statusCanceled: 'Отменено',
  incomingTitle: 'Входящие файлы',
  incomingFrom: '{name} хочет отправить вам:',
  accept: 'Принять',
  reject: 'Отклонить',
  totalSize: 'Общий размер',
  sendTo: 'Отправить {name}'
}

export const shareCopy: Record<Lang, ShareCopy> = { en, fa, ja, ru }
