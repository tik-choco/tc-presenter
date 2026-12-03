import { getLocale } from './index'

export const AI_MESSAGES = {
  en: {
    title: 'Settings', visionHint: 'Use vision judge during refine (configure Vision in Settings)', default: 'Default', vision: 'Vision', orchestrator: 'Deck planning', worker: 'Slide generation', model: 'Model', concurrency: 'Parallel workers', speed: 'Speech speed', onboarding: 'Show introduction', language: 'Interface language',
    generateModelMissing: 'Deck generation needs a model. Add a connection in Settings › Connections, then choose models in Tasks.',
    openConnections: 'Open Settings › Connections',
  },
  ja: {
    title: '設定', visionHint: '改善時に視覚評価を使う（設定で Vision を指定）', default: '既定', vision: 'Vision', orchestrator: 'デッキ構成', worker: 'スライド生成', model: 'モデル', concurrency: '並列数', speed: '読み上げ速度', onboarding: '使い方を見る', language: '表示言語',
    generateModelMissing: 'デッキを生成するにはモデルが必要です。「設定」の「接続先」で接続先を追加し、「タスク」でモデルを選択してください。',
    openConnections: '設定の「接続先」を開く',
  },
  'zh-CN': {
    title: '设置', visionHint: '优化时使用视觉评估（请在设置中配置视觉模型）', default: '默认', vision: '视觉', orchestrator: '演示文稿规划', worker: '幻灯片生成', model: '模型', concurrency: '并行任务数', speed: '朗读速度', onboarding: '查看使用介绍', language: '界面语言',
    generateModelMissing: '生成演示文稿需要模型。请在“设置”的“连接”中添加连接，然后在“任务”中选择模型。',
    openConnections: '打开设置中的“连接”',
  },
  'zh-TW': {
    title: '設定', visionHint: '最佳化時使用視覺評估（請在設定中配置視覺模型）', default: '預設', vision: '視覺', orchestrator: '簡報規劃', worker: '投影片生成', model: '模型', concurrency: '並行工作數', speed: '朗讀速度', onboarding: '查看使用介紹', language: '介面語言',
    generateModelMissing: '產生簡報需要模型。請在「設定」的「連線」中新增連線，再到「任務」選擇模型。',
    openConnections: '開啟設定中的「連線」',
  },
}
export function aiText(key: keyof typeof AI_MESSAGES.en): string { return AI_MESSAGES[getLocale()][key] }
