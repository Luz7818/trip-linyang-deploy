/* 自动生成，勿手改。重新生成：node tools/gen-mock.js */
(function (M) {
  M.tot = {
 "config": {
  "sumo": {
   "binary": "sumo",
   "warmupSteps": 180,
   "incidentWarmupSteps": 60,
   "observationReconstructionMaxSteps": 600,
   "evaluationSteps": 180,
   "stepLengthS": 1,
   "seed": 42
  },
  "weights": {
   "semantic": 0.15,
   "simulation": 0.8,
   "stability": 0.05
  },
  "maxRevisionRequests": 1,
  "profiles": [],
  "validation": {
   "maxCollisions": 0,
   "maxTeleports": 0,
   "maxEmergencyStops": 10,
   "minMeanSpeedRatio": 0.35,
   "maxMeanOccupancyPercent": 45,
   "maxMeanHaltingVehicles": 35,
   "maxQueueGrowthVehicles": 20,
   "maxTimeLossAreaPerStep": 350,
   "minThroughputVehicles": 0,
   "passScore": 0.52,
   "reviseScore": 0.35,
   "occupancyScalePercent": 35,
   "haltingScaleVehicles": 20,
   "queueGrowthScaleVehicles": 10,
   "timeLossScalePerStep": 250,
   "throughputScaleVehicles": 20,
   "maxRelativeSpeedDropFraction": 0.08,
   "maxRelativeOccupancyIncreaseFraction": 0.12,
   "maxRelativeHaltingIncreaseFraction": 0.12,
   "maxRelativeQueueIncreaseVehicles": 3,
   "maxRelativeTimeLossIncreaseFraction": 0.08,
   "minRelativeThroughputRatio": 0.75
  },
  "allowedSpeedsMps": [
   13.9,
   16.7,
   19.4,
   22.2,
   25,
   27.8,
   30.6,
   33.33
  ],
  "firstCycleAllowedSpeedsMps": [
   27.8,
   30.6
  ],
  "maxDeltaMps": 5.6,
  "controlIntervalS": 180,
  "eventQuietMinutes": 30
 },
 "note": "V6 运行时配置直接取自 tot_runtime_config.json"
};
})(window.TRIP_MOCK = window.TRIP_MOCK || {});
