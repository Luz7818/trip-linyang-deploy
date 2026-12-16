"""TRIP 控制面（仅 Python 标准库）。

模块：
  core            统一响应包 / 6000 段错误码 / 原子写入 / 脱敏 / 请求上下文
  paths           路径白名单与逃逸防护
  channels        camera_channels.json 只读导入
  procs           Windows 进程身份 / 交互桌面 / 虚拟屏幕探测
  jobs            作业模型、有界 worker、日志游标、互斥组
  screenshot      新截图适配器（PowerShell + System.Drawing）
  capture_service K1~K16
  runtime_service R1~R9
  pipeline_service L1~L9
  router          路由分发
"""
