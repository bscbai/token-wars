# Token Wars: 算力征途 — 发布指南

> **版本**: v1.0  
> **更新日期**: 2026-06-09

---

## 目录

1. [进展状态](#1-进展状态)
2. [Steam 发布清单](#2-steam-发布清单)
3. [Epic Games Store 发布清单](#3-epic-games-store-发布清单)
4. [素材要求](#4-素材要求)
5. [技术准备](#5-技术准备)
6. [时间线](#6-时间线)

---

## 1. 进展状态

### ✅ 已完成
- GDD v2.0 游戏设计文档
- 服务端安全修复（CORS、限流、碰撞检测等）
- 客户端 Bug 修复（键位冲突、双重导航、UI 刷新等）
- Electron 桌面版打包（electron-packager）
- 占位图标 (build/icon.png)
- 构建脚本 (scripts/build-electron.js)
- GitHub 仓库同步
- 商店素材包：
  - 主胶囊图 `dist/screenshots/steam-capsule.svg` (680×300)
  - 战斗场景 `dist/screenshots/combat-scene.svg` (680×383)
  - 大厅界面 `dist/screenshots/lobby-hub.svg` (680×383)
  - 登录界面实拍 `dist/screenshots/00-live-login.png` (960×640)
  - Puppeteer 截图脚本 `scripts/capture-screenshots.js`
  - 素材清单 `dist/screenshots/steam-assets.html`

### 🔲 待完成

**Phase 1 — Steam 上架准备（预计 1-2 周）**
- [ ] 注册 Steamworks 开发者账号（$100）
- [ ] 准备商店页面素材（截图、预告片、描述）
- [ ] 创建 "即将推出" 商店页面
- [ ] 集成 Steamworks SDK（成就、云存档）

**Phase 2 — 游戏打磨（持续）**
- [ ] 新手引导流程（"第一次同步"教程）
- [ ] 协处理器收集与升级系统
- [ ] 战斗系统深度（战斗三角 + 连招系统）
- [ ] 赛季系统
- [ ] 社交系统（好友、公会）

**Phase 3 — 发布准备（发布前 2 周）**
- [ ] Beta 测试（邀请玩家）
- [ ] 宣传视频
- [ ] 社区搭建（Discord/QQ 群）
- [ ] 定价策略

---

## 2. Steam 发布清单

### 2.1 注册 Steamworks
1. 访问 https://partner.steamgames.com
2. 签署数字文书（需要个人 / 公司身份信息）
3. 支付 **$100** Steam Direct 费
4. 填写银行和税务信息（W-8BEN 非美国开发者用）

### 2.2 创建商店页面
需要的素材（详见第 4 节）：
- 主视觉图 (2560×1440)
- 至少 5 张截图
- 预告片 (30-120 秒)
- 短描述 + 长描述
- 系统需求
- 标签和分类

### 2.3 技术集成
- 集成 Steamworks SDK
  - 成就系统（建议 15-30 个成就）
  - 云存档
  - 好友邀请
- 商店页面提前 **2 周** 公示（积累愿望单）

### 2.4 审核与发布
- 审核周期：1-5 天
- 付费后 **30 天** 等待期
- 发布后可持续更新

### 2.5 收入分成
| 总收入 | 开发者 | Valve |
|--------|--------|-------|
| 0 - $1000万 | 70% | 30% |
| $1000万 - $5000万 | 75% | 25% |
| > $5000万 | 80% | 20% |

---

## 3. Epic Games Store 发布清单

### 3.1 注册开发者门户
1. 访问 https://dev.epicgames.com
2. 创建组织（需要商业信息）
3. 人工审核 **3-5 个工作日**
4. 配置税务和支付信息

### 3.2 技术集成
- 集成 Epic Online Services (EOS)
  - 账号认证
  - 成就系统
  - 云存档
- 使用 BuildPatch Tool 上传构建

### 3.3 提交审核
- 审核周期：**2-4 周**
- 审核严格，建议提前 **2-3 个月** 提交
- 需要年龄评级（IARC 免费）

### 3.4 收入分成
| 引擎 | 开发者 | Epic |
|------|--------|------|
| 任意引擎 | 88% | 12% |
| 虚幻引擎 | 93% | 7%（5% 引擎版税免除） |

---

## 4. 素材要求

### 4.1 截图（Steam + Epic 通用）
| 要求 | Steam | Epic |
|------|-------|------|
| 最少数量 | 5 张 | 5 张 |
| 分辨率 | 1920×1080 | 1920×1080+ |
| 格式 | PNG/JPEG | PNG/JPEG |
| 内容 | 实际游戏画面 | 实际游戏画面 |

### 4.2 视觉素材
| 素材 | 尺寸 | 用途 |
|------|------|------|
| 主视觉图 | 2560×1440 | Steam 库 + 首页推荐 |
| 竖版视觉图 | 1200×1600 | Epic 商店 |
| 宽版 Logo | 1920×1080 | Steam 页面顶部 |
| Logo | 512×512 透明 PNG | 通用 |
| 缩略图 | 460×215 | Steam 搜索结果 |

### 4.3 预告片
- 时长：30-120 秒
- 内容：**实际游戏画面**（非纯预渲染动画）
- 关键：前 5 秒抓住注意力
- 帧率：60fps 推荐

### 4.4 文案
| 类型 | Steam | Epic |
|------|-------|------|
| 短描述 | 可选 | 160-300 字符 |
| 长描述 | 推荐 | 2000-4000 字符 |
| 关键特性 | 3-5 个 | 5-10 个 |

---

## 5. 技术准备

### 5.1 Electron 桌面版 —— ✅ 已完成

```
npm run build       # 构建 Windows 版
npm run build:mac   # 构建 macOS 版
npm run build:linux # 构建 Linux 版
npm run build:all   # 全平台构建
```

输出目录：`dist/Token Wars-{platform}-{arch}/`

### 5.2 Steamworks SDK 集成
需要完成（未开始）：
1. 下载 Steamworks SDK (https://partner.steamgames.com)
2. 集成 `steam_api64.dll` 到 Electron 打包
3. 实现 Greenworks (Node.js Steamworks wrapper)
4. 对接成就、云存档、好友系统

### 5.3 Epic Online Services 集成
需要完成（未开始）：
1. 从 dev.epicgames.com 获取 SDK
2. 集成 EOS 账号认证
3. 实现成就和云存档

### 5.4 服务器部署
Token Wars 是多人在线游戏，需要：
- 生产服务器部署（可考虑：阿里云、腾讯云、AWS）
- 数据库（SQLite → 生产环境的迁移计划）
- DDoS 防护
- 监控和日志

### 5.5 单进程托管（Node 20 起可用）

服务端现在是 Node 20 兼容：`node:sqlite` 只在 Node ≥ 22.5 存在，更早的运行时
`Store` 会自动回退到 JSON 文件驱动（`server/data/jsonDatabase.js`），也可以用
`TW_STORE_DRIVER=json` 强制。因此任何支持 Node 20 的容器/托管平台都能起一个
常驻竞技场：

```sh
# 平台注入 PORT；数据写临时盘（重启即清空，适合演示竞技场）
NODE_ENV=production JWT_SECRET=<random> DEMO_HOUSEBOT=1 \
DB_PATH=/tmp/tokenwars.db TW_STORE_DRIVER=json node server/index.js
```

已验证：JSON 驱动与 SQLite 驱动共用同一套 `Store` 行为（写穿、脏跟踪、自动存盘、
对局归档与修剪），全量测试覆盖，并用子进程模拟「缺少 `node:sqlite`」验证自动回退。

注意：JSON 驱动把数据放在本地文件，**不适合多副本**；需要持久化或多实例时仍应上
外部数据库。平台级 FunctionWeb 部署（2026-11 实测）在控制面创建阶段返回
`SERVICE_993511 invalid deploy site configuration`，与本项目配置无关（换可见性、
端口、环境变量、域名前缀、最小执行配置均复现），因此当前推荐 Docker/Fly/自建 VPS
路径，配置见 [fly.toml](../fly.toml) 与 [Dockerfile](../Dockerfile)。

---

## 6. 时间线

```
Week 1-2:   Steamworks 注册 + 商店页面素材准备
Week 2-3:   提交 Steam 商店页面审核 + 开始 Steamworks SDK 集成
Week 3-7:   Steam 30 天等待期 + 游戏打磨（教程、协处理器系统）
Week 7:     Steam 发布
Week 8+:    Epic 开发者注册 + 提交审核
Week 12+:   Epic 发布（第二次曝光窗口）
```

---

## 附录：Steam 成就建议

| 成就名 | 触发条件 | 类型 |
|--------|---------|------|
| 初次同步 | 完成新手教程 | 铜 |
| Token 收藏家 | 收集 10 个稳定 Token | 铜 |
| 协处理器大师 | 收集所有协处理器 | 金 |
| 副本征服者 | 通关所有副本 | 银 |
| PvP 新星 | 达到 1200 评分 | 铜 |
| PvP 战神 | 达到 1800 评分 | 金 |
| 连胜 5 场 | PvP 5 连胜 | 银 |
| 挖矿达人 | 挖矿升级到 Lv5 | 铜 |
| 赛季勇者 | 赛季等级达到 Lv50 | 金 |
| 第一滴血 | 在 PvP 中首次击杀 | 铜 |
