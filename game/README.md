# 修复屎山 —— Escape A÷ 番外小游戏

在屎山里跑动、躲虫、修 bug、盖测试、丢 console.log，并在 `-o-` 上落 commit 存档。
清完甲虫和内存泄漏后踩亮 PR 过关；第 6 关还要变成一条蟒蛇导入模块，再回到横版终审关。

零依赖、零构建，直接打开 `game/index.html` 即可玩。存档只写 localStorage 的 `ea_bugfix_*`，与主线互不影响。
游戏画面不显示 HUD、按键提示与飘字；剧情对白框保留。

## 操作

| 按键 | 作用 |
| --- | --- |
| `WASD` / 方向键 | 移动；横版 `W` / `↑` 跳，`S` / `↓` 快落、下穿单杠 |
| `H` | 修虫（贴近按住） |
| `K` | 给祖传虫 / 祖传本体盖测试（有配额） |
| `J` | 丢 `console.log` 探针：照明、看穿假地块、晃停甲虫 |
| `空格` / `Enter` | 在 `-o-` 上落 commit；确认界面、翻对话 |
| `U` | 回档 |
| `O` | 图鉴 |
| `Esc` | 菜单 |
| `B` | 仅 `?box=1` 时：切换判定箱 |

触屏设备：左下摇杆移动，右下是修 / 测 / log / commit；顶部小键是回 / 图 / 菜。

## 网址

- GitHub Pages：<https://mainredstoner.github.io/escape-a-/game/index.html>
- 启动页：<https://mainredstoner.github.io/escape-a-/bugfix-game.html>
- 也可直接打开 `game/index.html`；根目录 `bugfix-game.html` 会转发参数。

参数：

| 参数 | 说明 |
| --- | --- |
| `?level=6` | 直达第 6 关简报（未解锁会被拉回第 1 关） |
| `?phase2=bad` / `?phase2=good` | 直达第 6 关相位 2 的迷宫 / 直线快线；只写 `?phase2` 默认 bad |
| `?phase3=bad` / `?phase3=good` | 直达第 6 关相位 3（横版终审）；只写 `?phase3` 默认 bad |
| `?box=1` | 显示判定箱，`B` 切换 |
| `?perf=1` | 显示帧率与绘制耗时 |
