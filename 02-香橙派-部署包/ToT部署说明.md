# 香橙派 ToT × SUMO 部署

本版本不再消费旧的 `*_分析.json`、`*_SUMO反馈_r1.json`、`*_修订分析.json`、`*_SUMO反馈_r2.json`。

新文件流：

```text
*_ToT候选.json
  -> *_ToT验证.json
  -> （如有REVISE）*_ToT修订.json
  -> *_ToT最终.json + *_最终决策.json
```

覆盖整个部署目录后执行：

```bash
cd /home/HwHiAiUser/deploy
chmod +x install_sumo_runner.sh
sudo ./install_sumo_runner.sh
sudo systemctl restart trip-sumo
journalctl -u trip-sumo -f
```

正常日志依次包含：

```text
[ToT第一阶段]
[ToT分档] PASS=... REVISE=... REJECT=...
[等待大模型修订] 或 [ToT完成]
[ToT第二阶段]
[ToT完成]
```

当候选包含 `traffic_context.flow_veh_per_hour_per_direction` 时，SUMO优先使用本次车辆观测对应的实时流量提示建立父快照；缺少该字段时才回退到 `tot_runtime_config.json` 的低/中/高预设。正式实验前应使用历史或实时交通数据标定流量换算和评分阈值。
