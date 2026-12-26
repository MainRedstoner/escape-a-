# 测试工具

按需运行，保险的话可以都跑一遍。

## 自动检查
```bash
python tools/check_js.py                # 运行时 JS 的括号 / 字符串 / 注释结构检查（不是完整语法，含 game/src/）
python tools/validate_script.py         # 剧本静态校验（顺带检查剧本数据能不能被解析），必须"校验通过"
python tools/simulate_playthrough.py 40 # 无头通关模拟，必须无死路 / 死循环 / 不可达结局
python tools/validate_game.py           # 小游戏关卡校验，改了 game/ 就必须跑，必须"关卡校验通过"
python tools/test_save_server.py        # 存档服务冒烟测试，必须"全部通过"
```
> 上面这些脚本（外加存档服务冒烟测试）在 PR 和推送 `main` / `dev` 时由 GitHub Actions 自动再跑一遍

## 亲自验证
打开网页观察改动是否正确应用。

---
> 除此之外还可以自己新增工具来测试其他项目。
