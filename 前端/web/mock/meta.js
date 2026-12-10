/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.meta = {
 "generatedAt": "2026-12-07 20:15:03",
 "refNow": "2026-12-07 20:15:03",
 "generator": "tools/gen-mock.js",
 "source": "只读真实配置：camera_channels.json / config.json / stake_config.json / stake_table.json / tot_runtime_config.json",
 "mockNotes": [
  "参考时间固定为 2026-12-07 20:15:03，10/15/30 分钟阈值推导结果不随真实时钟漂移。",
  "eventId 使用设计文档 D.3 的 EVT-xxx；真实链路的 case_id 为 group_<16hex>，两者同时提供。",
  "为控制文件体积，detections 仅在每个 role 的最后一帧（对应标注图的那一帧）保留完整检测框，其余帧为空数组；真实链路每帧都带 detections。",
  "原图仅提供每个 role 的最新一张（sequence=3），其余两张标记为不可用并给出原因。",
  "全部 14 台球机 calibrated=false，与真实链路一致（flow_calibration.json 无实际标定文件）。"
 ],
 "frontEndOnlyFields": [
  "TRIP_MOCK.eventMeta[].eventId / scenario / note（演示用别名与场景说明）",
  "TRIP_MOCK.eventMeta[].cameraId / stake / corridorId / travelDirection / level（演示用事件定位，真实链路取自 camera 与 scene_assessment）",
  "TRIP_MOCK.traffic.observations[].outcomeReason（未产生事件时的原因文案）",
  "TRIP_MOCK.operations[].eventId（真实链路按 eventId 查询操作记录）",
  "TRIP_MOCK.cameras[].state / stateReason / calibrated / lastObservation / lastObservedAt / recentEventCount / unhandledEventCount（演示用运行态，真实链路由后端上报）",
  "TRIP_MOCK.cameras[].groupRole / groupPeers（展示用三球机穷举分组，真实链路由接口层现算）",
  "TRIP_MOCK.system.subsystems / sync / cameras / dataRoot（演示用健康快照，真实链路由后端上报）"
 ]
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
