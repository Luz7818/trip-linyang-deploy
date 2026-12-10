/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.system = {
 "mode": "mock",
 "dataRoot": "D:\\TRIP\\yolo_output",
 "serverTime": "2026-12-07 20:15:03",
 "subsystems": [
  {
   "key": "screenshot",
   "name": "截图器",
   "state": "running",
   "lastActiveAt": "2026-12-07 20:15:00",
   "detail": "三球机每 5 秒各 1 张",
   "unavailable": true
  },
  {
   "key": "sync",
   "name": "WinSCP 同步",
   "state": "running",
   "lastActiveAt": "2026-12-07 20:14:52",
   "detail": "每 1 分钟",
   "unavailable": true
  },
  {
   "key": "yolo",
   "name": "YOLO 观测",
   "state": "degraded",
   "lastActiveAt": "2026-12-07 20:14:40",
   "detail": "识别服务 · 1 台球机离线",
   "unavailable": true
  },
  {
   "key": "analyzer",
   "name": "ToT 分析器",
   "state": "running",
   "lastActiveAt": "2026-12-07 20:14:30",
   "detail": "qwen3.5:4b-q4_K_M",
   "unavailable": true
  },
  {
   "key": "sumo",
   "name": "SUMO 验证",
   "state": "degraded",
   "lastActiveAt": "2026-12-07 20:14:40",
   "detail": "1 个事件验证失败、1 个事件流量未标定",
   "unavailable": true
  },
  {
   "key": "dashboard",
   "name": "本地决策看板",
   "state": "running",
   "lastActiveAt": "2026-12-07 20:15:03",
   "detail": "本机只读看板服务",
   "unavailable": false
  }
 ],
 "cameras": {
  "total": 14,
  "online": 13,
  "offline": 1,
  "offlineIds": [
   "G25-K2108+895-HZ"
  ]
 },
 "events": {
  "total": 12,
  "pending": 0,
  "processing": 0,
  "blocked": 0,
  "awaitingConfirm": 0,
  "dispatched": 0,
  "manual": 0,
  "revoked": 0,
  "suppressed": 0,
  "light": 0,
  "noSafePlan": 0,
  "error": 0
 },
 "sync": {
  "lastSuccessAt": "2026-12-07 20:14:52",
  "lastDurationSec": 3,
  "consecutiveFailures": 0
 },
 "errorFileCount": 2
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
