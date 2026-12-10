# G25 ToT 本地决策看板

这是工作电脑上的纯本地只读看板，不访问互联网，也不向任何第三方发送图片或决策。

## 数据约定

- 监听目录：`D:\TRIP\yolo_output`
- 最终结果：`事件名_ToT最终.json`
- 事故图片：与最终结果放在同一目录，名称为 `事件名.jpg`、`.jpeg`、`.png`、`.webp` 或 `.bmp`
- 看板每 5 秒自动刷新。

例如：

```text
D:\TRIP\yolo_output\K2106+580.jpg
D:\TRIP\yolo_output\K2106+580_ToT最终.json
```

## 首次安装

在上一级目录双击 `安装-本地决策看板.bat`。它会：

1. 检查 Python；
2. 删除旧的 `TRIP_WeCom_Final_Notifier` 企业微信计划任务；
3. 创建 `TRIP_Local_Decision_Dashboard` 登录自启任务；如果当前账号没有计划任务权限，则自动改用当前用户的登录启动项，不需要管理员权限；
4. 启动服务并打开 `http://127.0.0.1:8787/`。

以后只需双击 `打开-本地决策看板.bat`。卸载自启任务可运行 `卸载-本地决策看板.bat`，不会删除任何事故图片或决策 JSON。

## 手动启动与排错

```powershell
python dashboard_server.py --root "D:\TRIP\yolo_output" --open
```

日志文件为当前目录中的 `dashboard.log`。若页面没有事件，先确认 WinSCP 已把香橙派上的 `*_ToT最终.json` 和同名事故图片同步回 `D:\TRIP\yolo_output`。
