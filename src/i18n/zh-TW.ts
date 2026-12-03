import type { TranslationKey } from './en'

const zhTW = {
  'common.close': '關閉',
  'onboarding.welcome.title': '歡迎使用 TC Presenter！',
  'onboarding.welcome.body1': 'TC Presenter 可根據你的資料自動產生投影片，並使用大型語言模型和語音合成自動配音。',
  'onboarding.welcome.body2': '請先設定大型語言模型的連線。之後可隨時在「設定」頁面修改。',
  'onboarding.llm.title': '連接大型語言模型',
  'onboarding.llm.body': '支援任何與 OpenAI 相容的 API，包括 OpenAI、LM Studio 和 Ollama。',
  'onboarding.llm.baseUrl': 'API 基礎網址',
  'onboarding.llm.apiKey': 'API 金鑰（若不需要，可留空）',
  'onboarding.llm.model': '模型',
  'onboarding.llm.test': '測試連線',
  'onboarding.llm.testing': '正在連線…',
  'onboarding.llm.testOk': '連線成功！',
  'onboarding.llm.testError': '連線失敗：{message}',
  'onboarding.features.title': '準備就緒！',
  'onboarding.features.body': '先新增資料，再到「編輯」頁面產生簡報，然後開始簡報。',
  'onboarding.features.sources': '資料：從 tc-news 或 tc-note 分享內容，也可手動新增。',
  'onboarding.features.editor': '編輯：自動產生和編輯簡報。',
  'onboarding.features.present': '簡報：自動朗讀講稿，也可顯示 VRM 簡報角色。',
  'onboarding.features.settings': '設定：管理模型服務、語音合成服務、共享網路和介面語言。',
  'onboarding.features.footer': '現在就來製作你的簡報吧！',
  'onboarding.nav.start': '開始使用',
  'onboarding.nav.back': '返回',
  'onboarding.nav.next': '儲存並繼續',
  'onboarding.nav.done': '完成',
} satisfies Record<Extract<TranslationKey, `onboarding.${string}` | 'common.close'>, string>

export default zhTW
