# Inspiration & Engineering Storyboard

一個以本機編輯為主、發佈成只讀公開靜態網站（Vercel）嘅個人視覺靈感同工程思維畫布。

用來收集同消化 X（工程思維、多 Agent 協作、取捨判斷）、Pinterest（設計與審美參考）同 GitHub（Skills 與項目）嘅原始視覺素材，保留原貌、避免文字轉譯折損，並喺無限點陣畫布上用連線、AI 結構拆解卡同個人判斷便簽建立脈絡。

## 核心功能

- **120fps GPU 無限點陣 Storyboard 畫布（桌面端）**：純淨 `#EDEAE7` 暖紙點陣工作枱配合獨立 `will-change: transform` GPU 圖層、單幀 rAF 鏡頭管道同 78% 參考片開屏取景（平滑平移 `H`／長按 `Space`、縮放 `+`/`-`/`⌘0` 與右下角精簡縮放膠囊，已移除小地圖）。頂部為精簡懸浮 **Studio File Bar**，左上角工作區大標題支援本機即時點擊重命名，畫布分頁支援本機拖曳或 `Alt+←`/`Alt+→` 自訂排序（排喺第一位嘅畫布會自動成為重載同公開靜態站嘅預設首頁），全線原子寫入 `content/site.json`，並支援 `#board=<slug>` 深層連結；全線筆記、標題與圖說統一採用 `Shantell Sans` 英文字體並徹底移除中文字體與介面文案。
- 喺 `Select & Drag` 模式下，**輕點粉紅便簽或藍色 AI 卡**就可以放大閱讀。本機編輯時，粉紅便簽會自動儲存，AI 評語要撳 `Edit` 再撳 `Save` 先會更新。撳 `Linked card →` 可以睇來源，撳 `Locate on board` 會將畫布鏡頭對準筆記。由卡面文字拖曳超過 4px 就可以移動卡片或連到母卡。
- 筆記、來源卡同圖片燈箱各自支援 **75% 至 180% 縮放**。按住 `⌘` 或 `Ctrl` 再撳 `+`、`-` 或 `0`，就可以放大、縮細或重設。點擊來源卡入面嘅圖片會喺原有視窗打開燈箱，再點圖片可以切換 100% 同 175%。喺網頁版，按住 `⌘`、`Ctrl`、`Shift` 或 `Alt` 點圖片會保留瀏覽器原有嘅連結操作。撳一次 `Esc` 關燈箱，再撳多次關來源卡。
- **拖曳疊放母→子自動連線（Drag-onto-Parent）與手繪雙翼箭嘴**：由純函式引擎 `src/core/reparenting.ts` 與 `src/core/edgeRouting.ts` 驅動，將任何卡片或筆記拖放到另一張卡片上方時會顯示深藍高亮框與 `"Drop to connect as child ↓"` 提示；放手即自動建立 `母→子` 深藍曲線、關聯 `sourceItemId`、防循環檢查並自動於母卡下方 `84px` 平衡排位，2 個以上子卡即時形成共幹分支（shared-trunk fan-out）。每條連線末端改用 Park-Miller 確定性手繪開放式雙翼鋼筆箭嘴（微彎不對稱弧線＋自然圓角筆觸），徹底取代機械實心三角形 `<marker>`。
- **個人版 Excalidraw 手繪圖層與實時拖曳橡皮擦（`src/core/sketchGeometry.ts`）**：
  - 採用 Park-Miller 確定性 seed 驅動嘅 RoughJS 式不完美手繪引擎（平移縮放零閃爍）：自由手繪筆（`P`）、收筆重疊手繪圓圈／橢圓（`O`，按住 `Shift` 鎖正圓）、雙筆微出角手繪方框（`R`，按住 `Shift` 鎖正方）、微彎開翼手繪箭嘴（`L`，按住 `Shift` 鎖 `15°`），配備 4 款精選紙面墨水（Crimson Red、Blueprint Navy、Charcoal Ink、Terracotta）。
  - 實時線段碰撞橡皮擦（`E`）：拖曳經過任何筆劃或形狀會留低 Excalidraw 同款漸隱尾跡並將命中物件降至 `22%` 鬼影預覽，按住 `Alt` 可中途恢復，第一次按 `Esc` 僅取消當前擦除而不離開工具，放手批次刪除並支援 `⌘Z`／工具列 Undo 按原圖層次序完整還原。
  - 底部浮動工具欄固定正中（`width: max-content`、`flex-shrink: 0`），打開右上角 Studio Drawer 或左側 Inbox 均維持 `0px` 位移與零壓縮。
- **Excalidraw Riso Zine 開卡體驗 × 實時跳舞小星星合唱團 × 立體紙張接觸光影**：
  - 頂欄保持極簡，只保留工作區標題重命名、畫布分頁同安靜嘅 `public` / `draft` 狀態掣。
  - 點開來源卡就可以用側邊卡面、底部 dock 分頁鍵或鍵盤 `1`/`2`/`3`/`[`/`]` 喺三張卡之間切換。
    - **Card 01（Source）**：由 `src/core/risoPaper.ts` 與 `src/core/tactileEngine.ts` 生成 Park-Miller 確定性手撕紙底邊 SVG，讓撕紙毛邊直接投射方向 04 式暖色階梯接觸陰影同柔和環境光影；懸停或點擊段落即刷上芥末黃螢光筆並爆出確定性墨點粒子，直接逐字剪存原話（反白選字唔會誤觸，刪剪報即時取消高亮）。
    - **Card 02（AI Read）**：淡藍紫 Riso 校樣紙呈現結構化工程取捨讀解。
    - **Card 03（Margin Cuts）**：奶油黃橫線拍紙簿（`#faf4c6`），配無邊框直寫標籤同筆記欄、微傾模切印章貼紙，以及常駐跳舞嘅 5 粒 Rubber Hose 小星星合唱團（`<hose-rating>`），點星星即喚醒／哄睡並持久化寫入卡片 `rating`（`0..5`）與公開快照。
  - 畫布來源卡、AI 讀解卡、粉紅便簽、Manila 資料夾與開卡紙張全面統一採用暖色階梯接觸光影，令每張紙都有真實紙張厚度與浮離質感。
- **`⌘N` 安全快捷鍵＋8 位 Rubber Hose 輪換卡通小人**：新增粉紅便簽改為 **`⌘N` / `Ctrl+N`**（停用單按 `N` 防誤觸）；引入 [`finktheartist/rubber-hose-ui`](https://github.com/finktheartist/rubber-hose-ui) 9 個 MIT 授權 24 FPS 元件，並由非重複洗牌班底 `src/core/characterCast.ts` 驅動 `RubberHoseStage`，每次新增便簽都會喺左下角輪換彈出唔同嘅 1930 年代手繪角色（多士爐 `DING!`、揮手剔號 `SPLAT!`、長號 `TOOT!`、五星踢腿 `POP!`、發光燈膽 `CLICK!`、氣球雀仔 `TWEET!`、溫度計 `PHEW!`、紅圓頂 `BOP!`）。
- **Manila Folder 私人 Inbox 資料夾**支援收錄網址、揀圖上傳同用 `⌘V` 貼截圖。撳 `I` 或工具列嘅 Inbox 就可以直接貼網址，每次 `Drop` 成功後可以即刻貼下一條。由卡片或 `Pin` 拖到畫布就可以指定位置。拖返入 Inbox 或撳 `Esc` 可以取消拖放。直接撳 `Pin` 會將卡片放喺畫面中央，連續放入嘅卡片會逐張錯開。公開建置（`npm run build`）自動剔除 `content/inbox.json`、所有 `published: false` 草稿畫布及未被引用嘅私人圖片。
- **響應式手機視圖（`< 768px`）**：公開網站喺手機瀏覽時自動切換為視覺卡片流，支援按畫布、來源類型、`KEEP` 標記同關鍵字搜尋（涵蓋原文、GitHub 欄位、關聯 AI 拆解與個人判斷）。

## 快速啟動

需求：Node.js 22.18+（執行 `seed:x` 需要 Node 原生 TypeScript 匯入支援）。

```bash
npm install
npm run seed:x   # 擷取首批 5 條真實 X 帖、本地快取圖片並建立初始畫布
npm run dev      # 啟動本機編輯器（預設 http://127.0.0.1:5174）
```

## 常用指令

| 指令 | 用途 |
|---|---|
| `npm run dev` | 啟動本機 Storyboard 編輯器（啟用 `/__local/*` API 同 Inbox） |
| `npm run seed:x` | 抓取種子 X 帖與圖片寫入 `content/`（冪等，唔會覆蓋已有畫布） |
| `npm test` | 執行全部 Vitest 單元、整合同回歸測試 |
| `npm test -- tests/round16-blindspots.test.ts` | 驗證筆記、圖片燈箱、跨分頁儲存同刪除後復原 |
| `npm test -- tests/round17-obsidian-seamless-canvas.test.ts` | 檢查 Obsidian 頂欄同浮層嘅樣式範圍，驗證開板、⌘0 同定位筆記時嘅上下留白 |
| `npm test -- tests/round18-inbox-ux.test.ts` | 檢查 Inbox 自動聚焦、輸入法、連續收錄、Pin 同 Web 及 Obsidian 分割畫面嘅拖放位置 |
| `npm run build` | 執行 `tsc --noEmit` 同 Vite 靜態建置，產出只含已發佈內容嘅 `dist/` |
| `npm run build:obsidian` | 打包離線 Obsidian 插件至 `dist-obsidian/`。畫布樣式限定於 `.sb-obsidian-root`，原生頂欄樣式只套用到 `inspiration-storyboard-view` 分頁。 |
| `npm run preview` | 預覽 `dist/` 靜態公開站（`http://127.0.0.1:4173`） |
| `npm run verify` | 執行 Playwright 真實 Chrome 端對端驗證、文字邊界量測並更新 `proof/` 截圖 |

## 目錄結構

```text
├── content/                         # 本機可讀寫資料（Git 追蹤或按需忽略草稿）
│   ├── site.json                    # 網站標題、副標題、個人簡介
│   ├── inbox.json                   # 私人收件箱（公開建置時自動剔除）
│   ├── boards/
│   │   ├── agent-spec-debate.json   # 已發佈畫布（published: true）
│   │   ├── making-of-storyboard.json # 本專案完整決策記錄、參考片循環與 11 輪迭代畫布（published: true）
│   │   └── visual-taste-draft.json  # 私人草稿範例（published: false，唔會打包入 dist）
│   └── assets/                      # 本機快取頭像、帖文圖片與貼上截圖
├── docs/
│   └── decisions-inspiration-storyboard.md  # 需求訪談決策記錄
├── public/
│   └── rubber-hose-ui/              # MIT 授權獨立動畫元件（button / toggle / tabs / toast / tooltip + LICENSE）
├── scripts/
│   ├── seed-real-x.mjs              # 真實 X 種子資料擷取腳本
│   └── verify-prove-it.mjs          # 真實 Chrome 互動、文字量測、Rubber Hose 元件與截圖驗證
├── src/
│   ├── obsidian/                    # Excalidraw 式 `.storyboard.md` Obsidian 插件（VaultAdapter、離線網址剪藏、StoryboardView 與設定頁）
│   ├── core/
│   │   ├── types.ts                 # 核心資料型別、紅筆手繪路徑、路徑正規化與文件驗證
│   │   ├── store.ts                 # 不可變畫布操作、連線、筆記、手繪筆跡與復原、Inbox 轉移與搜尋
│   │   ├── inboxDrag.ts             # Inbox 拖曳門檻、放手位置換算同連續 Pin 錯位
│   │   ├── publishFilter.ts         # 公開快照白名單過濾與引用圖片清單提取
│   │   ├── rubberHoseBridge.ts      # SSR 安全 9 元件載入器、標籤裁剪與二次貝茲曲線平滑
│   │   ├── characterCast.ts         # 8 位 Rubber Hose 卡通角色非重複洗牌班底
│   │   ├── workspaceOverlay.ts      # 嚴格互斥浮層狀態機、工具模式與鍵盤快捷鍵解析（含 ⌘N）
│   │   ├── indexDeck.ts             # 03 Index Fan 實體三卡疊層狀態機與鍵盤翻卡（1/2/3/[/]）解析
│   │   ├── sketchGeometry.ts        # Excalidraw／RoughJS 確定性手繪幾何（圓／框／箭嘴）、線段擦膠碰撞與漸隱軌跡
│   │   ├── tactileEngine.ts         # 精確阻尼彈簧、3D 傾斜、撥卡物理、Park-Miller 撕紙／手繪框／墨水粒子與疊卡運算
│   │   ├── risoPaper.ts             # 卡片星級驗證與合唱團文案、FNV-1a 確定性撕紙幾何與分層紙張光影
│   │   ├── prototypeLab.ts          # 四方向審美實驗室不可變狀態機與網址預覽解析
│   │   ├── boardOrder.ts            # 畫布分頁自訂排序、不可變重排與公開快照次序過濾
│   │   ├── noteInspector.ts         # 縮放範圍、百分比同來源卡查找
│   │   ├── edgeRouting.ts           # 參考片同款共幹分支（shared-trunk fan-out）、曲線路由與 Park-Miller 手繪雙翼箭嘴
│   │   └── reparenting.ts           # 拖曳疊放母→子命中偵測、防循環檢查與 84px/44px 避障平衡排位
│   ├── server/
│   │   ├── fetchers.ts              # X (FxTwitter + X Article)、GitHub、Pinterest/OG 擷取與圖片驗證
│   │   └── localApiPlugin.ts        # Vite 本機檔案 API（/__local/*）、fs.deny 保護與靜態發佈 hook
│   ├── api/client.ts                # 前端本機／公開工作區載入與持久化客戶端
│   ├── components/
│   │   ├── StoryboardCanvas.tsx     # 120fps GPU 點陣畫布、拖曳疊放母→子掛接、紅筆手繪、逐卡聚焦與共幹連線
│   │   ├── RubberHoseStage.tsx      # 左下角 8 位 Rubber Hose 輪換卡通反應舞台
│   │   ├── SourceCard.tsx           # 原生 X 卡片、GitHub、Pinterest、截圖卡、外部 ✦ 圖說與取捨標記
│   │   ├── NoteCard.tsx             # 統一 Shantell Sans 淺藍紫 AI 協作筆記卡與粉紅手寫判斷卡
│   │   ├── NoteInspector.tsx        # 放大閱讀同編輯筆記、跳轉來源、定位畫布
│   │   ├── InspectorControls.tsx    # 筆記、來源卡同圖片燈箱共用嘅縮放控制同快捷鍵
│   │   ├── workspaceEvents.ts       # 識別鍵盤同剪貼簿事件所屬嘅 Obsidian 分頁同輸入欄
│   │   ├── EvidenceDrawer.tsx       # Excalidraw Riso Zine 手撕紙邊三卡疊層、奶油黃拍紙簿與實時 `<hose-rating>` 小星星合唱團
│   │   ├── InboxPanel.tsx           # Manila Folder 私人 Inbox（網址收錄、貼圖、拖放同 Pin）
│   │   └── MobileStream.tsx         # 手機端視覺卡片流與即時篩選
│   ├── App.tsx                      # Studio File Bar（含即時重命名與 public/draft 切換）、互斥狀態機與序列化防抖儲存
│   └── styles/app.css               # 點陣工作枱、方向 04 分層紙張接觸光影、Manila Folder 與 Riso Zine 開卡疊層
├── tests/                           # 單元、整合同回歸測試
├── DESIGN.md                        # 去 AI 味審美準則與用戶已確認設計決策
├── PLAN.md                          # 專案架構計劃
└── vercel.json                      # Vercel 靜態部署設定
```

## 配合本機 Coding Agent 生成 AI 拆解卡

系統刻意唔綁定任何額外 LLM API Key。你可以喺本機開 `npm run dev` 隨手貼網址或截圖入畫布，然後直接同你常用嘅本機 Agent（例如 Antigravity、Claude Code、Codex）講：

> 讀取 `content/boards/<slug>.json`，幫新加入但未有拆解卡嘅素材寫入 `aiNotes`（遵守 `src/core/types.ts` 嘅 `AIBreakdown` 結構，按來源類型抽出關鍵取捨，每欄精簡），再補上對應 `connections`。

寫入 JSON 後重載瀏覽器即可見到淺藍紫結構拆解卡。

## 部署到 Vercel

1. 喺本機將需要公開嘅畫布切換為「已發佈 (Public)」（或喺對應 JSON 設 `"published": true`）。
2. 執行 `npm run build` 確認 `dist/public-data.json` 只包含已發佈畫布，且 `dist/content/assets/` 只包含已引用圖片。
3. 推送到 Git 倉庫並連接 Vercel（已附 `vercel.json`，自動執行 `npm run build` 並發佈 `dist/`）。
