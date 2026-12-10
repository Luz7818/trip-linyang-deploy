/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.eventOrder = [
 "EVT-003",
 "EVT-011",
 "EVT-005C",
 "EVT-005B",
 "EVT-005A",
 "EVT-001",
 "EVT-004",
 "EVT-002",
 "EVT-007",
 "EVT-008",
 "EVT-009",
 "EVT-010"
];
  M.eventMeta = {
 "EVT-003": {
  "eventId": "EVT-003",
  "caseId": "group_7fd1c2ddce82b945",
  "scenario": "事件关联抑制（同一球机同一等级 30 分钟安静期内）",
  "note": "",
  "cameraId": "G25-K2105+735-NJ",
  "stake": "K2105+735",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 },
 "EVT-011": {
  "eventId": "EVT-011",
  "caseId": "group_8b8a4994b0322f03",
  "scenario": "待处置（候选刚生成，SUMO 验证在途）",
  "note": "",
  "cameraId": "G25-K2105+628-NJ",
  "stake": "K2105+628",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 },
 "EVT-005C": {
  "eventId": "EVT-005C",
  "caseId": "group_b4263363a0990c3d",
  "scenario": "并发事件（处理中，等待大模型修订）",
  "note": "",
  "cameraId": "G25-K2108+000-HZ",
  "stake": "K2108+000",
  "corridorId": "nanjing_side_hangzhou_bound",
  "travelDirection": "杭州方向",
  "level": "heavy"
 },
 "EVT-005B": {
  "eventId": "EVT-005B",
  "caseId": "group_e822b8caed4fbb37",
  "scenario": "并发事件（转人工处置）",
  "note": "",
  "cameraId": "G25-K2106+250-NJ",
  "stake": "K2106+250",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 },
 "EVT-005A": {
  "eventId": "EVT-005A",
  "caseId": "group_212a4b84112dbb0b",
  "scenario": "并发事件（已登记下发）",
  "note": "",
  "cameraId": "G25-K2105+735-NJ",
  "stake": "K2105+735",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 },
 "EVT-001": {
  "eventId": "EVT-001",
  "caseId": "group_3d414a2c3c560104",
  "scenario": "正常选优（含修订回路）",
  "note": "",
  "cameraId": "G25-K2105+628-NJ",
  "stake": "K2105+628",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "heavy"
 },
 "EVT-004": {
  "eventId": "EVT-004",
  "caseId": "group_6d5c645aa027bd86",
  "scenario": "轻度拥堵（无管控动作）",
  "note": "",
  "cameraId": "G25-K2106+580-HZ",
  "stake": "K2106+580",
  "corridorId": "nanjing_side_hangzhou_bound",
  "travelDirection": "杭州方向",
  "level": "light"
 },
 "EVT-002": {
  "eventId": "EVT-002",
  "caseId": "group_2d4302b52874f1ad",
  "scenario": "无安全方案（三个候选全 reject → 回退修订一次 → 仍无 pass）",
  "note": "",
  "cameraId": "G25-K2107+000-NJ",
  "stake": "K2107+000",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 },
 "EVT-007": {
  "eventId": "EVT-007",
  "caseId": "group_f89ee3a217a0d496",
  "scenario": "阻塞：跨线流量未标定，SUMO 验证已中止",
  "note": "",
  "cameraId": "G25-K2107+250-HZ",
  "stake": "K2107+250",
  "corridorId": "nanjing_side_hangzhou_bound",
  "travelDirection": "杭州方向",
  "level": "heavy"
 },
 "EVT-008": {
  "eventId": "EVT-008",
  "caseId": "group_6b9666885eea92e5",
  "scenario": "数据异常：最终结果 schema_version 不在白名单",
  "note": "",
  "cameraId": "G25-K2106+580-HZ",
  "stake": "K2106+580",
  "corridorId": "nanjing_side_hangzhou_bound",
  "travelDirection": "杭州方向",
  "level": "medium"
 },
 "EVT-009": {
  "eventId": "EVT-009",
  "caseId": "group_c4006051d940bae9",
  "scenario": "数据异常：候选文件 JSON 解析失败",
  "note": "",
  "cameraId": "G25-K2107+000-NJ",
  "stake": "K2107+000",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "heavy"
 },
 "EVT-010": {
  "eventId": "EVT-010",
  "caseId": "group_43186875bb59a7a9",
  "scenario": "已下发后撤销",
  "note": "",
  "cameraId": "G25-K2106+250-NJ",
  "stake": "K2106+250",
  "corridorId": "hangzhou_side_nanjing_bound",
  "travelDirection": "南京方向",
  "level": "medium"
 }
};
  M.events = M.events || {};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
