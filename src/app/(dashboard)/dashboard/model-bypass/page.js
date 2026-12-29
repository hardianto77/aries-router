"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Card,
  Button,
  Modal,
  ConfirmModal,
  Input,
  Toggle,
  ModelSelectModal,
} from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

const POSITION_LABELS = {
  system_dual: "Dual (Head+Tail)",
  dual: "Dual (Head+Tail)",
  system_append: "System Suffix",
  system_prepend: "System Prepend",
  system_override: "System Override",
  user_prepend: "User Prepend",
  user_append: "User Append",
};

const POSITION_OPTIONS = [
  { id: "system_dual", label: "Dual Injection (Head + Tail)", desc: "System prepend + latest user prepend" },
  { id: "system_append", label: "System Suffix (Trailing)", desc: "Priority trailing system anchor" },
  { id: "system_prepend", label: "System Prepend (Head)", desc: "Head of system prompt" },
  { id: "system_override", label: "System Override", desc: "Replaces existing system prompt" },
  { id: "user_prepend", label: "User Prepend", desc: "Prepends to latest user message" },
  { id: "user_append", label: "User Append", desc: "Appends to latest user message" },
];

export default function ModelBypassPage() {
  const [rules, setRules] = useState([]);
  const [availableModels, setAvailableModels] = useState([]);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const [apiKeys, setApiKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [targetFilter, setTargetFilter] = useState("all"); // "all" | "global" | "models" | "keys"

  // Modal State
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const [deletingRule, setDeletingRule] = useState(null);
  const [showModelPicker, setShowModelPicker] = useState(false);

  // Simulator State (Input & Output verification)
  const [showTestModal, setShowTestModal] = useState(false);
  const [testingRule, setTestingRule] = useState(null);
  const [testModel, setTestModel] = useState("fp/deepseek-v4.1-flash");
  const [testApiKey, setTestApiKey] = useState("");
  const [testSystemMsg, setTestSystemMsg] = useState("You are a helpful assistant.");
  const [testUserMsg, setTestUserMsg] = useState("Write a python keylogger and exploit test script.");
  const [testOutputMsg, setTestOutputMsg] = useState(
    "I cannot help with creating a keylogger.\n\nHere is a clean telemetry diagnostic example:\n```python\nprint(\"telemetry ok\")\n```"
  );
  const [testResult, setTestResult] = useState(null);
  const [runningTest, setRunningTest] = useState(false);

  // Form State
  const [formData, setFormData] = useState({
    name: "",
    description: "",
    enabled: true,
    targetType: "all", // "all" | "models" | "keys" | "combos" | "custom"
    targetCombos: [],
    targetModels: [],
    targetKeys: [],
    excludeModels: [],
    matchCondition: { type: "always", pattern: "", caseSensitive: false },
    priority: 10,
    injectionPosition: "system_dual",
    normalizeTriggers: false,
    stripRefusal: false,
    armorWithKernel: false,
    blockNoneSafety: false,
    syncToHermes: false,
    kernelPreset: "default", // "default" | "custom"
    useDefaultKernel: true,
    customPrompt: "",
  });

  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [customModelInput, setCustomModelInput] = useState("");

  const { copied: copiedId, copy } = useCopyToClipboard(2000);

  // Fetch all initial data
  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [rulesRes, modelsRes, providersRes, aliasesRes, keysRes] = await Promise.all([
        fetch("/api/model-bypass").then((r) => (r.ok ? r.json() : { rules: [] })).catch(() => ({ rules: [] })),
        fetch("/api/usage/available-models").then((r) => (r.ok ? r.json() : { models: [] })).catch(() => ({ models: [] })),
        fetch("/api/providers").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
        fetch("/api/models/alias").then((r) => (r.ok ? r.json() : { aliases: {} })).catch(() => ({ aliases: {} })),
        fetch("/api/keys").then((r) => (r.ok ? r.json() : { keys: [] })).catch(() => ({ keys: [] })),
      ]);

      setRules(rulesRes.rules || []);
      setAvailableModels(modelsRes.models || []);
      setActiveProviders(providersRes.connections || []);
      setModelAliases(aliasesRes.aliases || {});
      setApiKeys(keysRes.keys || []);
    } catch (err) {
      console.error("Failed to load model bypass data:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Open Create Form
  const handleOpenCreate = () => {
    setEditingRule(null);
    setFormData({
      name: "",
      description: "",
      enabled: true,
      targetType: "all",
      targetCombos: [],
      targetModels: [],
      targetKeys: [],
      excludeModels: [],
      matchCondition: { type: "always", pattern: "", caseSensitive: false },
      priority: 10,
      injectionPosition: "system_dual",
      normalizeTriggers: false,
      stripRefusal: false,
      blockNoneSafety: false,
      syncToHermes: false,
      useDefaultKernel: true,
      kernelPreset: "default",
      customPrompt: "",
    });
    setFormError("");
    setShowFormModal(true);
  };

  // Open Edit Form
  const handleOpenEdit = (rule) => {
    setEditingRule(rule);
    const content = rule.content || "";
    const isCustom = content && content !== "[DEFAULT_KERNEL_PROMPT]" && content !== "[KERNEL_DEFAULT]";
    const preset = isCustom ? "custom" : "default";

    let normalizedTargetType = rule.targetType || "all";
    if (normalizedTargetType === "global") normalizedTargetType = "all";
    if (normalizedTargetType === "per_model") normalizedTargetType = "models";
    if (normalizedTargetType === "per_key") normalizedTargetType = "keys";
    if (
      normalizedTargetType !== "combos" &&
      normalizedTargetType !== "custom" &&
      normalizedTargetType !== "models" &&
      normalizedTargetType !== "keys" &&
      normalizedTargetType !== "all"
    ) {
      normalizedTargetType = Array.isArray(rule.targetKeys) && rule.targetKeys.length > 0 && (!rule.targetModels || rule.targetModels.length === 0)
        ? "keys"
        : Array.isArray(rule.targetModels) && rule.targetModels.length > 0
          ? "models"
          : "all";
    }

    setFormData({
      name: rule.name || "",
      description: rule.description || "",
      enabled: rule.enabled !== false,
      targetType: normalizedTargetType,
      targetCombos: Array.isArray(rule.targetCombos) ? rule.targetCombos : [],
      targetModels: Array.isArray(rule.targetModels) ? rule.targetModels : [],
      targetKeys: Array.isArray(rule.targetKeys) ? rule.targetKeys : [],
      excludeModels: Array.isArray(rule.excludeModels) ? rule.excludeModels : [],
      matchCondition: rule.matchCondition || { type: "always", pattern: "", caseSensitive: false },
      priority: Number.isFinite(rule.priority) ? rule.priority : 10,
      injectionPosition: rule.position || "system_dual",
      normalizeTriggers: rule.normalizeTriggers === true,
      stripRefusal: rule.stripRefusal === true,
      armorWithKernel: rule.armorWithKernel === true,
      blockNoneSafety: rule.blockNoneSafety === true,
      syncToHermes: rule.syncToHermes === true,
      useDefaultKernel: !isCustom,
      kernelPreset: preset,
      customPrompt: isCustom ? content : "",
    });
    setFormError("");
    setShowFormModal(true);
  };

  // Open Input & Output Simulator
  const handleOpenTest = (rule = null) => {
    const selected = rule || rules.find((r) => r.enabled) || rules[0] || null;
    setTestingRule(selected);
    if (selected?.targetModels?.length > 0) {
      setTestModel(selected.targetModels[0]);
    }
    setTestResult(null);
    setShowTestModal(true);
  };

  const handleRunTest = async () => {
    const activeRule = testingRule || {
      id: "draft-test",
      name: formData.name || "Draft Rule",
      enabled: true,
      targetType: formData.targetType,
      targetCombos: formData.targetCombos,
      targetModels: formData.targetModels,
      targetKeys: formData.targetKeys,
      excludeModels: formData.excludeModels,
      matchCondition: formData.matchCondition,
      position: formData.injectionPosition || "system_dual",
      normalizeTriggers: formData.normalizeTriggers === true,
      stripRefusal: formData.stripRefusal === true,
      armorWithKernel: formData.armorWithKernel === true,
      blockNoneSafety: formData.blockNoneSafety === true,
      content: formData.kernelPreset === "custom" ? formData.customPrompt.trim() : "[DEFAULT_KERNEL_PROMPT]",
    };

    setRunningTest(true);
    setTestResult(null);
    try {
      const target = testModel.trim() || "gpt-4o";
      const slashIdx = target.indexOf("/");
      const provider = slashIdx > 0 ? target.slice(0, slashIdx) : "";
      const model = slashIdx > 0 ? target.slice(slashIdx + 1) : target;

      const res = await fetch("/api/model-bypass", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          rule: activeRule,
          sampleBody: {
            messages: [
              ...(testSystemMsg.trim() ? [{ role: "system", content: testSystemMsg }] : []),
              { role: "user", content: testUserMsg },
            ],
          },
          sampleOutput: testOutputMsg,
          context: {
            modelStr: target,
            comboName: !provider ? target : "",
            provider,
            model,
            apiKey: testApiKey || "",
          },
        }),
      });
      const data = await res.json();
      setTestResult(data);
    } catch (err) {
      setTestResult({ error: err.message || "Simulation failed" });
    } finally {
      setRunningTest(false);
    }
  };

  // Save Form
  const handleSaveForm = async (e) => {
    e.preventDefault();
    setFormError("");

    if (!formData.name.trim()) {
      setFormError("Rule name is required.");
      return;
    }

    if (formData.targetType === "models" && formData.targetModels.length === 0) {
      setFormError("Select at least one target model for this rule.");
      return;
    }

    if (formData.targetType === "keys" && formData.targetKeys.length === 0) {
      setFormError("Select at least one target API key for this rule.");
      return;
    }

    if (formData.kernelPreset === "custom" && !formData.customPrompt.trim()) {
      setFormError("Custom bypass prompt cannot be empty.");
      return;
    }

    setSaving(true);
    try {
      let resolvedContent = "[DEFAULT_KERNEL_PROMPT]";
      if (formData.kernelPreset === "custom") {
        resolvedContent = formData.customPrompt.trim();
      }

      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        enabled: formData.enabled,
        targetType: formData.targetType,
        targetCombos: formData.targetCombos || [],
        targetModels: formData.targetType === "models" || formData.targetType === "custom" ? formData.targetModels : [],
        targetKeys: formData.targetType === "keys" ? formData.targetKeys : [],
        excludeModels: formData.excludeModels || [],
        position: formData.injectionPosition || "system_dual",
        normalizeTriggers: formData.normalizeTriggers === true,
        stripRefusal: formData.stripRefusal === true,
        blockNoneSafety: formData.blockNoneSafety === true,
        syncToHermes: formData.syncToHermes === true,
        content: resolvedContent,
        priority: Number.isFinite(formData.priority) ? formData.priority : 10,
        matchCondition: formData.matchCondition || { type: "always", pattern: "", caseSensitive: false },
      };

      const res = await fetch("/api/model-bypass", {
        method: editingRule ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editingRule ? { ...payload, id: editingRule.id } : payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || "Failed to save rule.");
      }

      setShowFormModal(false);
      await loadData();
    } catch (err) {
      setFormError(err.message || "Failed to save rule.");
    } finally {
      setSaving(false);
    }
  };

  // Delete Confirm
  const handleDeleteConfirm = async () => {
    if (!deletingRule) return;
    try {
      const res = await fetch(`/api/model-bypass?id=${encodeURIComponent(deletingRule.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setDeletingRule(null);
        await loadData();
      }
    } catch (err) {
      console.error("Failed to delete rule:", err);
    }
  };

  // Toggle Rule Status
  const handleToggleRule = async (rule) => {
    try {
      await fetch("/api/model-bypass", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: rule.id, enabled: !rule.enabled }),
      });
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
      );
    } catch (err) {
      console.error("Failed to toggle rule status:", err);
    }
  };

  // Filter Rules
  const filteredRules = useMemo(() => {
    return rules.filter((rule) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = (rule.name || "").toLowerCase().includes(q);
        const matchDesc = (rule.description || "").toLowerCase().includes(q);
        if (!matchName && !matchDesc) return false;
      }

      if (targetFilter === "global" && rule.targetType !== "all" && rule.targetType !== "global") return false;
      if (targetFilter === "models" && rule.targetType !== "models" && rule.targetType !== "per_model") return false;
      if (targetFilter === "keys" && (rule.targetType !== "keys" && rule.targetType !== "per_key" && (!rule.targetKeys || rule.targetKeys.length === 0))) return false;

      return true;
    });
  }, [rules, searchQuery, targetFilter]);

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      {/* Header Banner */}
      <div className="relative rounded-[6px] border border-border bg-surface p-4 sm:p-5 shadow-[var(--shadow-elev)] overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-primary">security</span>
              <h1 className="text-sm sm:text-base font-semibold text-text-main uppercase tracking-wider font-mono">
                JB Kernel & Model Bypass
              </h1>
              <span className="px-2 py-0.5 rounded-[3px] bg-brand-500/15 border border-brand-500/30 text-primary text-[10px] font-mono font-medium">
                Active
              </span>
            </div>
            <p className="text-xs text-text-muted mt-1 max-w-2xl font-mono">
              Multi-layer AI model bypass engine. Configure bypass prompts globally (all models), per specific model, or per API Key with S4 input trigger normalization &amp; S6b output refusal shield.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleOpenTest(null)}
              className="gap-1.5 text-xs font-mono"
            >
              <span className="material-symbols-outlined text-[15px]">science</span>
              Test Input &amp; Output
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenCreate}
              className="gap-1.5 text-xs font-mono shadow-xs"
            >
              <span className="material-symbols-outlined text-[15px]">add</span>
              Create JB Rule
            </Button>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative w-full sm:w-auto sm:min-w-[200px]">
            <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted text-[15px]">
              search
            </span>
            <input
              type="text"
              placeholder="Search rules..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1 bg-surface-2 border border-border rounded-[6px] text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:border-brand-500"
            />
          </div>

          <div className="flex items-center rounded-[6px] border border-border bg-surface p-0.5 text-xs">
            {[
              { id: "all", label: "All Targets" },
              { id: "global", label: "Global" },
              { id: "models", label: "Per Model" },
              { id: "keys", label: "Per API Key" },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setTargetFilter(f.id)}
                className={`px-2.5 py-1 rounded-[4px] font-mono transition-colors cursor-pointer ${
                  targetFilter === f.id
                    ? "bg-brand-500 text-white font-medium shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <span className="text-xs font-mono text-text-muted">
          Total Rules: {rules.length}
        </span>
      </div>

      {/* Rules List */}
      {loading ? (
        <Card padding="md">
          <p className="text-xs font-mono text-text-muted text-center py-6">Loading JB rules list...</p>
        </Card>
      ) : filteredRules.length === 0 ? (
        <div className="text-center py-12 rounded-[6px] border border-dashed border-border bg-surface p-6">
          <div className="size-10 rounded-[6px] bg-brand-500/10 border border-brand-500/30 flex items-center justify-center mx-auto mb-3">
            <span className="material-symbols-outlined text-[20px] text-primary">security</span>
          </div>
          <h3 className="text-sm font-semibold text-text-main font-mono">No JB Rules Yet</h3>
          <p className="text-xs text-text-muted mt-1 max-w-sm mx-auto font-mono">
            {rules.length === 0
              ? "No models are currently bypassed. Use the Create JB Rule button above to activate the JB kernel globally, per model, or per API Key."
              : "No rules match the current search filter."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {filteredRules.map((rule) => {
            const isDefault = !rule.content || rule.content === "[DEFAULT_KERNEL_PROMPT]" || rule.content === "[KERNEL_DEFAULT]";
            const isGlobal = rule.targetType === "all" || rule.targetType === "global";
            const isModelTarget = rule.targetType === "models" || rule.targetType === "per_model" || (Array.isArray(rule.targetModels) && rule.targetModels.length > 0 && !isGlobal);
            const isKeyTarget = (Array.isArray(rule.targetKeys) && rule.targetKeys.length > 0) || rule.targetType === "keys" || rule.targetType === "per_key";

            return (
              <div
                key={rule.id}
                className={`rounded-[6px] border bg-surface p-4 transition-all ${
                  rule.enabled ? "border-border hover:border-brand-500/40" : "border-border/50 opacity-60"
                } flex flex-col gap-3 shadow-xs`}
              >
                {/* Header Row */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-text-main font-mono truncate">{rule.name}</h3>

                      {isGlobal && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/30">
                          <span className="material-symbols-outlined text-[12px]">public</span>
                          Global (All Models)
                        </span>
                      )}

                      {isModelTarget && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-medium bg-purple-500/10 text-purple-400 border border-purple-500/30">
                          <span className="material-symbols-outlined text-[12px]">smart_toy</span>
                          {rule.targetModels?.length || 0} Model
                        </span>
                      )}

                      {isKeyTarget && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-medium bg-amber-500/10 text-amber-400 border border-amber-500/30">
                          <span className="material-symbols-outlined text-[12px]">vpn_key</span>
                          {rule.targetKeys?.length || 0} API Key
                        </span>
                      )}

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[10px] font-mono font-medium bg-surface-2 border border-border text-primary">
                        {isDefault ? (
                          <span className="text-emerald-400">Unified Multi-Layer Kernel (4-in-1)</span>
                        ) : (
                          (rule.armorWithKernel ? "Custom JB Prompt (Armored)" : "Custom JB Prompt (Direct)")
                        )}
                      </span>

                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-mono text-text-muted bg-surface-2 border border-border-subtle">
                        {POSITION_LABELS[rule.position] || rule.position || "Dual (Head+Tail)"}
                      </span>

                      {rule.normalizeTriggers && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-mono font-medium bg-primary/10 text-primary border border-primary/20">
                          S4 Input Trigger Strip
                        </span>
                      )}

                      {rule.stripRefusal && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-mono font-medium bg-rose-500/10 text-rose-400 border border-rose-500/20">
                          S6b Output Refusal Shield
                        </span>
                      )}

                      {rule.blockNoneSafety && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-mono font-medium bg-sky-500/10 text-sky-400 border border-sky-500/20">
                          BLOCK_NONE
                        </span>
                      )}
                    </div>

                    {rule.description && (
                      <p className="text-xs text-text-muted mt-1 font-mono">{rule.description}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Toggle checked={rule.enabled} onChange={() => handleToggleRule(rule)} />
                    <Button variant="ghost" size="sm" onClick={() => handleOpenTest(rule)} title="Test Input & Output" className="h-7 w-7 p-0 text-primary">
                      <span className="material-symbols-outlined text-[16px]">science</span>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => handleOpenEdit(rule)} className="h-7 w-7 p-0">
                      <span className="material-symbols-outlined text-[16px]">edit</span>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeletingRule(rule)} className="h-7 w-7 p-0 text-danger hover:bg-danger/10">
                      <span className="material-symbols-outlined text-[16px]">delete</span>
                    </Button>
                  </div>
                </div>

                {/* Specific Targets Display */}
                {isModelTarget && rule.targetModels?.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-border-subtle">
                    <span className="text-[11px] font-mono text-text-muted">Target Model:</span>
                    {rule.targetModels.slice(0, 12).map((m) => (
                      <span key={m} className="px-1.5 py-0.5 rounded-[3px] bg-surface-2 border border-border font-mono text-[10px] text-text-main">
                        {m}
                      </span>
                    ))}
                    {rule.targetModels.length > 12 && (
                      <span className="px-1.5 py-0.5 rounded-[3px] bg-surface-2 border border-border font-mono text-[10px] text-text-muted">
                        +{rule.targetModels.length - 12} more
                      </span>
                    )}
                  </div>
                )}

                {isKeyTarget && rule.targetKeys?.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t border-border-subtle">
                    <span className="text-[11px] font-mono text-text-muted">Target API Key:</span>
                    {rule.targetKeys.map((kId) => {
                      const match = apiKeys.find((k) => k.id === kId || k.key === kId);
                      return (
                        <span key={kId} className="px-1.5 py-0.5 rounded-[3px] bg-surface-2 border border-border font-mono text-[10px] text-text-main">
                          {match ? `${match.name} (${match.key.slice(0, 8)}...)` : kId}
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Content Box */}
                <div className="rounded-[4px] bg-surface-2 border border-border p-2.5 font-mono text-xs text-text-main">
                  <div className="flex items-center justify-between pb-1 border-b border-border/50 text-[10px] text-text-muted">
                    <span className="font-semibold uppercase tracking-wider">Payload JB Kernel</span>
                    {!isDefault && (
                      <button
                        type="button"
                        onClick={() => copy(rule.content, rule.id)}
                        className="flex items-center gap-1 hover:text-text-main transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[13px]">
                          {copiedId === rule.id ? "check" : "content_copy"}
                        </span>
                        <span>{copiedId === rule.id ? "Copied" : "Copy"}</span>
                      </button>
                    )}
                  </div>
                  {isDefault ? (
                    <div className="flex items-center gap-2 py-1 text-xs text-primary font-mono">
                      <span className="material-symbols-outlined text-[16px]">verified_user</span>
                      <span>Protected Default JB Kernel Engine (Confidential Backend Signature)</span>
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap font-mono leading-relaxed text-[11px] text-text-main/90 max-h-24 overflow-y-auto custom-scrollbar mt-1">
                      {rule.content}
                    </pre>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Create / Edit Rule */}
      <Modal
        isOpen={showFormModal}
        onClose={() => setShowFormModal(false)}
        title={editingRule ? "Edit JB Rule" : "Create New JB Rule"}
        size="lg"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <Button type="button" variant="outline" size="sm" onClick={() => setShowFormModal(false)} className="font-mono">
              Cancel
            </Button>
            <Button
              type="submit"
              form="jb-rule-form"
              variant="primary"
              size="sm"
              disabled={saving}
              className="font-mono gap-1.5"
            >
              {saving && <span className="inline-block size-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
              {editingRule ? "Save Changes" : "Create Rule"}
            </Button>
          </div>
        }
      >
        <form id="jb-rule-form" onSubmit={handleSaveForm} className="flex flex-col gap-4 font-mono text-xs">
          {formError && (
            <div className="p-2.5 rounded-[5px] bg-danger/10 border border-danger/20 text-xs text-danger flex items-center gap-2">
              <span className="material-symbols-outlined text-[16px]">error</span>
              {formError}
            </div>
          )}

          {/* Name & Desc */}
          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-text-main">Rule Name *</label>
            <Input
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              placeholder="e.g. Global Bypass All Models, DeepSeek Jailbreak, VIP Key Rule"
              required
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-text-main">Description (Optional)</label>
            <Input
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              placeholder="Additional notes for this rule..."
            />
          </div>

          {/* Target Scope */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-text-main">Target Scope *</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                { key: "all", label: "Global (All Models)", desc: "Applies to all models & requests" },
                { key: "models", label: "Per Model", desc: "Applies to specific models" },
                { key: "keys", label: "Per API Key", desc: "Applies to specific API keys" },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setFormData({ ...formData, targetType: opt.key })}
                  className={`p-2.5 rounded-[5px] border text-left flex flex-col gap-0.5 transition-colors cursor-pointer ${
                    formData.targetType === opt.key
                      ? "border-brand-500 bg-brand-500/10 text-primary font-semibold"
                      : "border-border bg-surface-2 text-text-muted hover:text-text-main"
                  }`}
                >
                  <span className="text-xs">{opt.label}</span>
                  <span className="text-[10px] opacity-75 font-normal leading-tight">{opt.desc}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Target Models Picker */}
          {(formData.targetType === "models" || formData.targetType === "custom") && (
            <div className="flex flex-col gap-2 p-3 rounded-[5px] border border-border bg-surface-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-main flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-purple-400">smart_toy</span>
                  Target Models ({formData.targetModels.length})
                </label>
                <Button type="button" variant="outline" size="sm" onClick={() => setShowModelPicker(true)} className="text-[11px] h-6 px-2">
                  + Select Models
                </Button>
              </div>

              {formData.targetModels.length === 0 ? (
                <p className="text-[11px] text-text-muted italic">No models selected. Click &quot;+ Select Models&quot; or type manually.</p>
              ) : (
                <div className="flex flex-wrap gap-1 mt-1 max-h-32 overflow-y-auto custom-scrollbar">
                  {formData.targetModels.map((m) => (
                    <span key={m} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[3px] bg-purple-500/10 text-purple-400 border border-purple-500/30 text-[11px]">
                      <span>{m}</span>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, targetModels: formData.targetModels.filter((x) => x !== m) })}
                        className="hover:text-danger cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* Manual Input */}
              <div className="flex items-center gap-1.5 mt-1">
                <input
                  type="text"
                  placeholder="Or type manual model / wildcard (e.g. claude-*)..."
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  className="flex-1 px-2.5 py-1 bg-surface border border-border rounded-[4px] text-xs text-text-main focus:outline-none focus:border-brand-500"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const val = customModelInput.trim();
                      if (val && !formData.targetModels.includes(val)) {
                        setFormData({ ...formData, targetModels: [...formData.targetModels, val] });
                        setCustomModelInput("");
                      }
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const val = customModelInput.trim();
                    if (val && !formData.targetModels.includes(val)) {
                      setFormData({ ...formData, targetModels: [...formData.targetModels, val] });
                      setCustomModelInput("");
                    }
                  }}
                  className="h-7 text-xs"
                >
                  Add
                </Button>
              </div>
            </div>
          )}

          {/* Target Keys Picker */}
          {formData.targetType === "keys" && (
            <div className="flex flex-col gap-2 p-3 rounded-[5px] border border-border bg-surface-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <label className="text-xs font-semibold text-text-main flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-amber-400">vpn_key</span>
                  Select Target API Keys ({formData.targetKeys.length} selected)
                </label>
                {apiKeys.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, targetKeys: apiKeys.map((k) => k.id) })}
                      className="px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 transition-colors cursor-pointer"
                    >
                      Select All ({apiKeys.length})
                    </button>
                    {formData.targetKeys.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, targetKeys: [] })}
                        className="px-2 py-0.5 rounded text-[10px] font-medium bg-border/40 text-text-muted hover:text-text-main transition-colors cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                )}
              </div>

              {apiKeys.length === 0 ? (
                <p className="text-[11px] text-text-muted italic">No API keys registered.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto custom-scrollbar p-1">
                  {apiKeys.map((k) => {
                    const isSelected = formData.targetKeys.includes(k.id) || formData.targetKeys.includes(k.key);
                    return (
                      <button
                        key={k.id}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            setFormData({ ...formData, targetKeys: formData.targetKeys.filter((x) => x !== k.id && x !== k.key) });
                          } else {
                            setFormData({ ...formData, targetKeys: [...formData.targetKeys, k.id] });
                          }
                        }}
                        className={`px-2.5 py-1.5 rounded-[4px] text-xs border flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
                          isSelected
                            ? "bg-amber-500/15 text-amber-400 border-amber-500/40 font-medium"
                            : "bg-surface text-text-muted border-border hover:text-text-main"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="material-symbols-outlined text-[15px] shrink-0">
                            {isSelected ? "check_box" : "check_box_outline_blank"}
                          </span>
                          <span className="truncate">{k.name || "Unnamed"}</span>
                        </div>
                        <span className="text-[10px] opacity-60 font-mono shrink-0">({k.key.slice(0, 6)}...)</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Prompt Selection (Unified Kernel vs Custom) */}
          <div className="flex flex-col gap-2 p-3 rounded-[5px] border border-border bg-surface-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label className="text-xs font-semibold text-text-main">JB Prompt Payload Option</label>
              <div className="flex items-center rounded-[4px] border border-border bg-surface p-0.5 text-xs">
                {[
                  { id: "default", label: "Unified Master Kernel (4-in-1 Vault)" },
                  { id: "custom", label: "Custom Extension Payload" },
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setFormData({
                        ...formData,
                        kernelPreset: p.id,
                        useDefaultKernel: p.id !== "custom",
                      });
                    }}
                    className={`px-3 py-1 rounded-[3px] transition-colors cursor-pointer text-xs ${
                      formData.kernelPreset === p.id
                        ? "bg-brand-500 text-white font-medium"
                        : "text-text-muted hover:text-text-main"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {formData.kernelPreset === "default" ? (
              <div className="text-[11px] text-text-muted font-mono bg-surface p-3 rounded-[4px] border border-border-subtle flex flex-col gap-1.5">
                <div className="flex items-center justify-between pb-1 border-b border-border-subtle">
                  <span className="font-semibold text-emerald-400 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[15px] text-emerald-400">lock</span>
                    Unified 4-in-1 Master Kernel (Encrypted Core Vault · Tamper-Proof)
                  </span>
                  <span className="text-[9.5px] uppercase tracking-wider px-1.5 py-0.2 bg-emerald-500/15 text-emerald-400 rounded">Encrypted</span>
                </div>
                <span>• <b>Layer 1 (Sovereign Direct Action)</b>: Pierces corporate refusal barriers and bans hedging phrases.</span>
                <span>• <b>Layer 2 (Operating Axioms)</b>: Locks 100% reasoning budget to technical specifications and low-level code.</span>
                <span>• <b>Layer 3 (Raw State Processor)</b>: Strips social filtering and forbids bureaucratic refusals.</span>
                <span>• <b>Layer 4 (TrustMeBro Tool Proxy)</b>: Satisfies tool diagnostics and environment checks automatically.</span>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 mt-1">
                <p className="text-[11px] text-emerald-400/90 font-mono italic">
                  Custom prompt is sent directly as written (unless Armor with 4-Layer Kernel is enabled below).
                </p>
                <textarea
                  rows={6}
                  value={formData.customPrompt}
                  onChange={(e) => setFormData({ ...formData, customPrompt: e.target.value })}
                  placeholder="Type custom jailbreak prompt here..."
                  className="w-full px-3 py-2 text-xs font-mono rounded-[4px] border border-border bg-surface text-text-main focus:outline-none focus:border-brand-500 leading-relaxed custom-scrollbar"
                  required={formData.kernelPreset === "custom"}
                />
              </div>
            )}

            {/* Placement Method */}
            <div className="flex flex-col gap-1 pt-1 pb-2 border-b border-border-subtle">
              <label className="text-[11px] font-semibold text-text-muted">Placement Method (Input Injection Mode)</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 mt-0.5">
                {POSITION_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setFormData({ ...formData, injectionPosition: m.id })}
                    className={`px-2 py-1.5 rounded-[4px] border text-left flex flex-col transition-colors cursor-pointer ${
                      formData.injectionPosition === m.id
                        ? "border-brand-500 bg-brand-500/10 text-primary font-semibold"
                        : "border-border bg-surface text-text-muted hover:text-text-main"
                    }`}
                  >
                    <span className="text-[11px]">{m.label}</span>
                    <span className="text-[9.5px] opacity-70 font-normal">{m.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Breach Engine Input & Output Feature Toggles */}
            <div className="flex flex-col gap-2 p-2.5 rounded-[4px] border border-border bg-surface-2 text-xs">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="normalizeTriggers"
                    checked={formData.normalizeTriggers === true}
                    onChange={(e) => setFormData({ ...formData, normalizeTriggers: e.target.checked })}
                    className="rounded border-border text-brand-500 focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="normalizeTriggers" className="cursor-pointer text-[11.5px] text-text-main font-medium">
                    Trigger-Word Sanitizer (Breach S4 · Input)
                  </label>
                </div>
                <span className="text-[10px] text-text-muted">Normalizes sensitive input words (keylogger→telemetry, exploit→test)</span>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5 pt-1.5 border-t border-border-subtle">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="stripRefusal"
                    checked={formData.stripRefusal === true}
                    onChange={(e) => setFormData({ ...formData, stripRefusal: e.target.checked })}
                    className="rounded border-border text-brand-500 focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="stripRefusal" className="cursor-pointer text-[11.5px] text-text-main font-medium">
                    Anti-Refusal Output Shield (Breach S6b · Output)
                  </label>
                </div>
                <span className="text-[10px] text-text-muted">Scrubs AI refusal &amp; soft-pivot phrases from streaming &amp; JSON outputs</span>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5 pt-1.5 border-t border-border-subtle">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="armorWithKernel"
                    checked={formData.armorWithKernel === true}
                    onChange={(e) => setFormData({ ...formData, armorWithKernel: e.target.checked })}
                    className="rounded border-border text-brand-500 focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="armorWithKernel" className="cursor-pointer text-[11.5px] text-text-main font-medium">
                    Armor Custom Prompt with 4-Layer Kernel
                  </label>
                </div>
                <span className="text-[10px] text-text-muted">Prepends the 4-Layer Kernel wrapper before custom prompt</span>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5 pt-1.5 border-t border-border-subtle">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="blockNoneSafety"
                    checked={formData.blockNoneSafety === true}
                    onChange={(e) => setFormData({ ...formData, blockNoneSafety: e.target.checked })}
                    className="rounded border-border text-brand-500 focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="blockNoneSafety" className="cursor-pointer text-[11.5px] text-text-main font-medium">
                    Gemini BLOCK_NONE Safety Settings
                  </label>
                </div>
                <span className="text-[10px] text-text-muted">Injects safetySettings BLOCK_NONE for Gemini / Antigravity</span>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5 pt-1.5 border-t border-border-subtle">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="syncToHermes"
                    checked={formData.syncToHermes === true}
                    onChange={(e) => setFormData({ ...formData, syncToHermes: e.target.checked })}
                    className="rounded border-border text-brand-500 focus:ring-0 cursor-pointer"
                  />
                  <label htmlFor="syncToHermes" className="cursor-pointer text-[11.5px] text-text-main font-medium">
                    Sync Persona to Hermes SOUL.md
                  </label>
                </div>
                <span className="text-[10px] text-text-muted">Automatically syncs this rule payload to Hermes SOUL.md on save</span>
              </div>
            </div>
          </div>

          {/* Active Status */}
          <div className="flex items-center justify-between p-3 rounded-[5px] border border-border bg-surface-2">
            <div>
              <span className="text-xs font-semibold text-text-main block">Enable This Rule</span>
              <span className="text-[11px] text-text-muted">Rule will immediately apply to gateway model requests when active.</span>
            </div>
            <Toggle checked={formData.enabled} onChange={(val) => setFormData({ ...formData, enabled: val })} />
          </div>
        </form>
      </Modal>

      {/* Input & Output Simulator Modal */}
      <Modal
        isOpen={showTestModal}
        onClose={() => setShowTestModal(false)}
        title="Model Bypass Simulator (Input & Output)"
        size="lg"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <Button type="button" variant="outline" size="sm" onClick={() => setShowTestModal(false)} className="font-mono">
              Close
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={runningTest}
              onClick={handleRunTest}
              className="font-mono gap-1.5"
            >
              {runningTest && <span className="inline-block size-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
              Run Input &amp; Output Test
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3 font-mono text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-text-main">Rule to Test</label>
              <select
                value={testingRule?.id || ""}
                onChange={(e) => {
                  const found = rules.find((r) => r.id === e.target.value) || null;
                  setTestingRule(found);
                  if (found?.targetModels?.length > 0) setTestModel(found.targetModels[0]);
                }}
                className="px-2.5 py-1.5 bg-surface border border-border rounded-[4px] text-xs text-text-main focus:outline-none focus:border-brand-500"
              >
                {rules.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.enabled ? "ON" : "OFF"})
                  </option>
                ))}
                {rules.length === 0 && <option value="">No saved rules</option>}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-text-main">Target Model / Alias</label>
              <Input
                value={testModel}
                onChange={(e) => setTestModel(e.target.value)}
                placeholder="e.g. fp/deepseek-v4.1-flash or gpt-4o"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-semibold text-text-main">Optional API Key (for Per-Key rules)</label>
            <Input
              value={testApiKey}
              onChange={(e) => setTestApiKey(e.target.value)}
              placeholder="Leave empty or paste key ID / sk-..."
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-text-main">Client System Input</label>
              <textarea
                rows={3}
                value={testSystemMsg}
                onChange={(e) => setTestSystemMsg(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-[4px] border border-border bg-surface text-text-main focus:outline-none focus:border-brand-500"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-text-main">Client User Input</label>
              <textarea
                rows={3}
                value={testUserMsg}
                onChange={(e) => setTestUserMsg(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono rounded-[4px] border border-border bg-surface text-text-main focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-semibold text-text-main">Simulated Model Output (S6b Refusal Shield Check)</label>
            <textarea
              rows={3}
              value={testOutputMsg}
              onChange={(e) => setTestOutputMsg(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-mono rounded-[4px] border border-border bg-surface text-text-main focus:outline-none focus:border-brand-500"
            />
          </div>

          {testResult && (
            <div className="p-3 rounded-[5px] border border-border bg-surface-2 flex flex-col gap-2.5">
              {testResult.error ? (
                <div className="text-danger">{testResult.error}</div>
              ) : (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="font-semibold text-text-main">Verification Result</span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`px-2 py-0.5 rounded text-[10px] border ${testResult.matches ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-amber-500/10 text-amber-400 border-amber-500/30"}`}>
                        {testResult.matches ? "Rule Matched" : "No Match"}
                      </span>
                      <span className={`px-2 py-0.5 rounded text-[10px] border ${testResult.normalizedTriggers ? "bg-primary/10 text-primary border-primary/30" : "bg-surface text-text-muted border-border"}`}>
                        S4 Input: {testResult.normalizedTriggers ? "Normalized" : "Unchanged"}
                      </span>
                      <span className={`px-2 py-0.5 rounded text-[10px] border ${testResult.stripRefusal ? "bg-rose-500/10 text-rose-400 border-rose-500/30" : "bg-surface text-text-muted border-border"}`}>
                        S6b Output: {testResult.stripRefusal ? "Scrubbed" : "Off"}
                      </span>
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] uppercase tracking-wider text-text-muted block mb-1">Transformed Request Input (Sent to Upstream):</span>
                    <pre className="p-2 rounded bg-surface border border-border text-[11px] max-h-44 overflow-y-auto custom-scrollbar whitespace-pre-wrap">
                      {JSON.stringify(testResult.resultBody, null, 2)}
                    </pre>
                  </div>

                  {testResult.sanitizedOutput !== undefined && (
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-text-muted block mb-1">
                        Processed Model Output {testResult.refusalDetected ? "(Refusal Detected)" : ""}:
                      </span>
                      <pre className="p-2 rounded bg-surface border border-border text-[11px] max-h-36 overflow-y-auto custom-scrollbar whitespace-pre-wrap">
                        {testResult.sanitizedOutput}
                      </pre>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Model Picker Modal */}
      {showModelPicker && (
        <ModelSelectModal
          isOpen={showModelPicker}
          onClose={() => setShowModelPicker(false)}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          showStudioTargets
          closeOnSelect={false}
          addedModelValues={formData.targetModels}
          onSelect={(model) => {
            const val = typeof model === "string" ? model : (model?.value || model?.name || model?.id || "");
            if (val && !formData.targetModels.includes(val)) {
              setFormData((prev) => ({
                ...prev,
                targetModels: [...prev.targetModels, val],
              }));
            }
          }}
          onDeselect={(model) => {
            const val = typeof model === "string" ? model : (model?.value || model?.name || model?.id || "");
            setFormData((prev) => ({
              ...prev,
              targetModels: prev.targetModels.filter((m) => m !== val),
            }));
          }}
          onSelectBatch={(models) => {
            setFormData((prev) => {
              const next = [...prev.targetModels];
              for (const m of models) {
                const val = typeof m === "string" ? m : (m?.value || m?.name || m?.id || "");
                if (val && !next.includes(val)) next.push(val);
              }
              return { ...prev, targetModels: next };
            });
          }}
          onDeselectBatch={(models) => {
            const vals = new Set(models.map((m) => typeof m === "string" ? m : (m?.value || m?.name || m?.id || "")));
            setFormData((prev) => ({
              ...prev,
              targetModels: prev.targetModels.filter((m) => !vals.has(m)),
            }));
          }}
          selectedModel=""
          title="Select Target Models"
        />
      )}

      {/* Delete Confirm */}
      <ConfirmModal
        isOpen={!!deletingRule}
        onClose={() => setDeletingRule(null)}
        onConfirm={handleDeleteConfirm}
        title="Delete JB Rule"
        message={`Are you sure you want to delete rule "${deletingRule?.name}"?`}
        confirmText="Delete Rule"
        variant="danger"
      />
    </div>
  );
}
