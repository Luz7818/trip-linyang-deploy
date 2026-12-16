from __future__ import annotations

from ..prompts import evaluation_prompt, generation_prompt, revision_prompt
from ..schemas import SemanticEvaluation, SpeedLimitPlan, TrafficState
from .utils import canonicalize_speed_plan, diversify_candidates, enforce_revision_direction, extract_candidate_items, extract_json, heuristic_semantic_evaluation


class HfLoraModel:
    """Local Transformers backend for a base Qwen checkpoint plus LoRA adapter.

    Heavy libraries are imported lazily, so the rest of the framework remains
    usable on an Orange Pi before the final fine-tuned checkpoint is ready.
    """

    def __init__(
        self,
        base_model_path: str,
        adapter_path: str | None = None,
        device_map: str = "auto",
        trust_remote_code: bool = True,
        max_new_tokens: int = 2048,
        temperature: float = 0.3,
        semantic_evaluation_mode: str = "model",
        enable_thinking: bool | None = None,
    ):
        try:
            import torch
            from transformers import AutoModelForCausalLM, AutoTokenizer
        except ImportError as exc:
            raise RuntimeError("请先安装 local-model 可选依赖：pip install -e .[local-model]") from exc
        self.torch = torch
        self.tokenizer = AutoTokenizer.from_pretrained(base_model_path, trust_remote_code=trust_remote_code)
        model = AutoModelForCausalLM.from_pretrained(
            base_model_path,
            device_map=device_map,
            torch_dtype="auto",
            trust_remote_code=trust_remote_code,
        )
        if adapter_path:
            try:
                from peft import PeftModel
            except ImportError as exc:
                raise RuntimeError("加载 LoRA adapter 需要 peft") from exc
            model = PeftModel.from_pretrained(model, adapter_path)
        self.model = model.eval()
        self.max_new_tokens = max_new_tokens
        self.temperature = temperature
        self.semantic_evaluation_mode = semantic_evaluation_mode
        self.evaluation_uses_model = semantic_evaluation_mode == "model"
        self.enable_thinking = enable_thinking

    def _chat(
        self,
        prompt: str,
        temperature: float | None = None,
        max_new_tokens: int | None = None,
    ) -> str:
        temp = self.temperature if temperature is None else temperature
        messages = [{"role": "user", "content": prompt}]
        template_kwargs = {
            "tokenize": False,
            "add_generation_prompt": True,
        }
        if self.enable_thinking is not None:
            template_kwargs["enable_thinking"] = self.enable_thinking
        text = self.tokenizer.apply_chat_template(messages, **template_kwargs)
        inputs = self.tokenizer([text], return_tensors="pt").to(self.model.device)
        kwargs = {
            "max_new_tokens": (
                self.max_new_tokens if max_new_tokens is None else max_new_tokens
            ),
            "do_sample": temp > 0,
        }
        if temp > 0:
            kwargs["temperature"] = temp
        with self.torch.inference_mode():
            generated = self.model.generate(**inputs, **kwargs)
        new_tokens = generated[0][inputs.input_ids.shape[1]:]
        return self.tokenizer.decode(new_tokens, skip_special_tokens=True)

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
                max_new_tokens=min(768, self.max_new_tokens),
            )
        )[0]
        revised = canonicalize_speed_plan(state, SpeedLimitPlan.from_dict(raw))
        return enforce_revision_direction(state, plan, revised, feedback)
