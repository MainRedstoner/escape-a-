# 对话框头像

这两张图来自本机安装的 `@deepseek-harness-tui`（dsh-tui）的像素立绘：

- `deepseek.png` ← `assets/whale-girl/whale-girl.png`（DeepSeek 鲸鱼娘）
- `claude.png` ← `assets/claude-girl/claude-girl.png`（Claude 橙发女孩）

处理方式：裁掉透明边、居中成正方形、LANCZOS 缩到 **144×144**（CSS 显示 76px / 触屏 58px，
2× 够用），PNG 优化后共约 66 KB。游戏运行时只读本地文件，没有网络请求，`file://` 直开可用。

重做头像时把源图路径改成自己的，跑一遍同样的裁剪 / 缩放即可；不要把它们塞进世界快照
（`game/src/ui.js` 的 `TALKERS` 只存路径和显示名）。
