# 鲸鱼小屋

[English](README.md) · **简体中文**

一个可以在浏览器里环顾的紫色鲸鱼主题卧室。房间用 Blender 脚本程序化建模，PBR 贴图由 Codex CLI 生成，最后用 Three.js 在网页里观看。

![雨夜的房间：窗外深蓝，室内暖灯](docs/night.jpg)

| 黄昏 | 白天 | 雾天 |
|:---:|:---:|:---:|
| ![黄昏：斜阳穿过窗户，在地板上拖出长影](docs/dusk.jpg) | ![白天](docs/day.jpg) | ![雾天：青蓝色的雾气，鲸鱼只剩剪影](docs/fog.jpg) |

![整个房间的俯视全景，去掉了天花板和靠近镜头的墙](docs/overview.jpg)

## 特点

- **四个场景**：夜晚、黄昏、白天、雾天，切换时用三秒平滑过渡
- **视角是桌上那个摄像头**：移动鼠标，画面会缓慢转动
- **HD-2D 风格的景深**、辉光、空气中的浮尘
- **PBR 和卡通两种渲染**：一键切换；卡通模式是在 PBR 材质上混入二分光照、描边和更平的贴图
- **会动的窗外**：下雨、雾气，还有一头在天上游的鲸鱼
- **小细节**：鱼缸里游动的鱼、摇曳的烛光、可以点击开关的灯
- **她会叫**：点「声音」打开以后能听到她的叫声「哦鲸鲸」（第一次打开要下载约 7 MB）
- 黄昏时斜阳从窗户照进来，窗棂、椅子和植物在地板上拖出长影

## 在网页里看（只需要 Node.js）

```bash
cd web
npm install
npm run dev
```

然后打开 <http://127.0.0.1:5173>。模型 `web/public/room.glb` 已经在仓库里，不需要 Blender。

- 移动鼠标环顾四周
- 点击台灯、落地灯、床头灯、灯笼可以开关
- 底部按钮：四个场景、下雨、景深、辉光、雾、卡通渲染、调色台

`npm run build` 会在 `web/dist` 生成可部署的静态文件（只给脚本用的图集不会打包进去，见 `web/vite.config.js`）。
推送到 `main` 后会自动发布到 GitHub Pages（`.github/workflows/pages.yml`）。调色按钮只在开发时显示；
在发布版网址后面加 `?desk` 也能打开。

仓库约 340 MB（主要是贴图），克隆需要一点时间。

## 修改场景（需要 Blender 5.1）

整个房间由 `scripts/build_room.py` 生成，尺寸、位置、材质都在脚本里。

```bash
blender -b -P scripts/build_room.py                  # 生成 room.blend、room.glb 和 renders/ 里的预览图
blender -b -P scripts/build_room.py -- --no-render   # 只生成模型，快很多
cd web && npm run sync                               # 把新的 room.glb 复制给网页
```

Windows 上 `blender` 通常不在 PATH 里，要写完整路径，例如 `"C:\Program Files\Blender Foundation\Blender 5.1\blender.exe"`。

`room.blend` 超过了 GitHub 的单文件上限，没有提交；跑一遍上面的命令就能得到。

其他脚本：

| 脚本 | 作用 |
|---|---|
| `scripts/roomlib.py` | 建模和 PBR 材质的工具函数 |
| `scripts/check_views.py` | 列出桌面摆件是否在摄像头画面内 |
| `scripts/check_glb.py` | 回读 `room.glb`，核对网格、材质、贴图 |
| `scripts/closeups.py` | 渲染局部特写到 `renders/closeups` |

## 重新生成贴图（需要 Codex CLI、Python、Pillow、NumPy）

```bash
python scripts/gen_textures.py                # 生成缺少的贴图并做后处理
python scripts/gen_textures.py floor_wood     # 重新生成某一张
python scripts/gen_textures.py --post         # 只重做后处理（法线、ORM 贴图）
```

基础色贴图由 Codex 生成，放在 `textures/raw`；法线和 ORM（AO / 粗糙度 / 金属度）贴图由脚本从基础色推导，输出到 `textures`。

## 调整画面

场景预设都在 `web/src/config.js` 里：

- `SCENES`：每个场景相对夜晚改了什么，包括天空、各组灯光、雾、材质颜色、辉光、曝光、调色
- `LIGHTS`：所有灯光和强度；`Sun_Beam` 是黄昏用的那束斜阳
- 每个场景的 `grade`：调色。画面先变成对数编码的灰片，再由一张 3D LUT 调成最终颜色；点「调色」打开调色台，用色轮分别调暗部、中间调、亮部，调好后把面板里那一行贴回 `config.js`，也可以导出 `.cube`
- `TOON`：卡通渲染的参数，`amount` 是 PBR 和卡通的混合比例（0 到 1），还有明暗交界的位置和软硬、描边粗细、饱和度等
- `VIEWS.webcam`：视场角、镜头能转动的幅度、锁定的对焦距离

## 目录

```
scripts/     Blender 建模脚本和贴图生成脚本
textures/    贴图（raw 是 Codex 的原始输出）
web/         Three.js 查看器（src/effects 里每个效果一个文件）
renders/     Blender 渲染的预览图
reference/   参考图
docs/        README 用的截图
```

## 许可

- 代码（`scripts/`、`web/src/` 等）：[MIT](LICENSE)
- 贴图、模型、参考图、渲染图、截图：[CC BY 4.0](LICENSE-ASSETS.md)，使用时请署名并附上本仓库链接
- 她的叫声（`web/public/voice/` 里的发声模型和 `web/src/voice/engine/`）来自[鲸鲸合成器](https://github.com/Fourdotszc/Deepseek-Chan_Synth)：引擎代码 MIT；模型权重和它合成的声音**仅限非商业用途**，不在上面的 CC BY 4.0 之内，详见那个仓库的说明
