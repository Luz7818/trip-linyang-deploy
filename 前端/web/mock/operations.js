/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.operations = [
 {
  "eventId": "EVT-005B",
  "operationId": "op-0002",
  "action": "takeover",
  "operator": "李警官",
  "operatedAt": "2026-12-07 20:14:05",
  "remark": "现场反馈瓶颈位置与仿真不一致，转人工研判",
  "result": "success",
  "resultMessage": null,
  "payload": {
   "opinion": "现场确认为故障车占用应急车道边缘，仿真瓶颈位置不匹配，先由警力现场处置，暂不登记下发。",
   "measures": [
    "field_dispatch",
    "police_on_site"
   ],
   "priority": "urgent"
  }
 },
 {
  "eventId": "EVT-005A",
  "operationId": "op-0001",
  "action": "dispatch",
  "operator": "张警官",
  "operatedAt": "2026-12-07 20:12:30",
  "remark": "已电话通知指挥中心值班员，情报板文案待发布",
  "result": "success",
  "resultMessage": null,
  "payload": {
   "planId": "tot_candidate_1",
   "actionCount": 2,
   "acknowledgeMock": true
  }
 },
 {
  "eventId": "EVT-010",
  "operationId": "op-0004",
  "action": "revoke",
  "operator": "王警官",
  "operatedAt": "2026-12-07 19:45:22",
  "remark": "现场已恢复通行，撤销限速登记",
  "result": "success",
  "resultMessage": null,
  "payload": {
   "reason": "现场已恢复通行，撤销限速登记"
  }
 },
 {
  "eventId": "EVT-010",
  "operationId": "op-0003",
  "action": "dispatch",
  "operator": "张警官",
  "operatedAt": "2026-12-07 19:20:10",
  "remark": "已登记下发",
  "result": "success",
  "resultMessage": null,
  "payload": {
   "planId": "tot_candidate_1",
   "actionCount": 2,
   "acknowledgeMock": true
  }
 }
];
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
