from __future__ import annotations

import json
import os
from urllib import error, request

from ..prompts import evaluation_prompt, generation_prompt, revision_prompt
from ..schemas import SemanticEvaluation, SpeedLimitPlan, TrafficState
from .utils import canonicalize_speed_plan, diversify_candidates, enforce_revision_direction, extract_candidate_items, extract_json, heuristic_semantic_evaluation


class OpenAICompatibleModel:
    """Calls a local/remote OpenAI-compatible chat-completions endpoint."""

    def __init__(
        self,
        base_url: str,
        model: str,
        api_key_env: str = "PI_TOT_API_KEY",
        timeout_s: float = 120.0,
        temperature: float = 0.3,
        max_tokens: int = 2048,
        semantic_evaluation_mode: str = "model",
        enable_thinking: bool | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.url = self.base_url + "/chat/completions"
        self.models_url = self.base_url + "/models"
        self.model = model
        self.api_key_env = api_key_env
        self.timeout_s = timeout_s
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.semantic_evaluation_mode = semantic_evaluation_mode
        self.evaluation_uses_model = semantic_evaluation_mode == "model"
        self.enable_thinking = enable_thinking

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        api_key = os.getenv(self.api_key_env, "")
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        return headers

    def _model_name(self) -> str:
        if self.model != "auto":
            return self.model
        req = request.Request(self.models_url, headers=self._headers(), method="GET")
        try:
            with request.urlopen(req, timeout=self.timeout_s) as response:
                body = json.loads(response.read().decode("utf-8"))
            self.model = str(body["data"][0]["id"])
        except (error.URLError, KeyError, IndexError, TypeError, ValueError) as exc:
            raise RuntimeError(
                f"无法从 {self.models_url} 自动获取模型名；请在配置中填写model.model"
            ) from exc
        return self.model

    def _chat(
        self,
        prompt: str,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> str:
        request_body = {
            "model": self._model_name(),
            "messages": [{"role": "user", "content": prompt}],
            "temperature": self.temperature if temperature is None else temperature,
            "max_tokens": self.max_tokens if max_tokens is None else max_tokens,
        }
        if self.enable_thinking is not None:
            request_body["chat_template_kwargs"] = {
                "enable_thinking": self.enable_thinking
            }
        payload = json.dumps(request_body).encode("utf-8")
        req = request.Request(self.url, data=payload, headers=self._headers(), method="POST")
        try:
            with request.urlopen(req, timeout=self.timeout_s) as response:
                body = json.loads(response.read().decode("utf-8"))
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"模型服务返回 HTTP {exc.code}: {detail[:500]}") from exc
        except error.URLError as exc:
            raise RuntimeError(f"无法连接模型服务 {self.url}: {exc.reason}") from exc
        try:
            return str(body["choices"][0]["message"]["content"])
        except (KeyError, IndexError, TypeError) as exc:
            raise RuntimeError(f"模型服务响应格式异常: {body}") from exc

    def generate_candidates(
        self, state: TrafficState, count: int, parent: SpeedLimitPlan | None = None
    ) -> list[SpeedLimitPlan]:
        raw = extract_candidate_items(self._chat(generation_prompt(state, count, parent)))
        plans = [SpeedLimitPlan.from_dict(item) for item in raw[:count]]
        return diversify_candidates(state, plans, count)

    def evaluate_candidate(
        self, state: TrafficState, plan: SpeedLimitPlan
    ) -> SemanticEvaluation:
        if self.semantic_evaluation_mode == "heuristic":
            return heuristic_semantic_evaluation(state, plan)
        raw = extract_json(self._chat(evaluation_prompt(state, plan), temperature=0.0))
        return SemanticEvaluation.from_dict(raw)

    def revise_candidate(
        self,
        state: TrafficState,
        plan: SpeedLimitPlan,
        feedback: dict,
        repair_round: int,
    ) -> SpeedLimitPlan:
        raw = extract_candidate_items(
            self._chat(
                revision_prompt(state, plan, feedback, repair_round),
                temperature=0.2,
                max_tokens=min(768, self.max_tokens),
            )
        )[0]
        revised = canonicalize_speed_plan(state, SpeedLimitPlan.from_dict(raw))
        return enforce_revision_direction(state, plan, revised, feedback)
