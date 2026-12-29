"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import ProviderLogoField from "@/shared/components/ProviderLogoField";
import { Badge, Button, Input, Modal, Select } from "@/shared/components";


const VARIANT_CONFIG = {
  openai: {
    title: "Add OpenAI Compatible",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    namePlaceholder: "OpenAI Compatible (Prod)",
    prefixPlaceholder: "oc-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your OpenAI-compatible API.",
    modelIdPlaceholder: "e.g. gpt-4, claude-3-opus",
    errorLabel: "OpenAI Compatible",
    hasApiType: true,
  },
  anthropic: {
    title: "Add Anthropic Compatible",
    type: "anthropic-compatible",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    namePlaceholder: "Anthropic Compatible (Prod)",
    prefixPlaceholder: "ac-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your Anthropic-compatible API. The system will append /messages.",
    modelIdPlaceholder: "e.g. claude-3-opus",
    errorLabel: "Anthropic Compatible",
    hasApiType: false,
  },
  moonshot: {
    title: "Add MoonshotAI Compatible",
    type: "openai-compatible",
    defaultBaseUrl: "https://api.moonshot.ai/v1",
    namePlaceholder: "MoonshotAI Compatible (Prod)",
    prefixPlaceholder: "mk-prod",
    baseUrlHint: "Use the base URL (ending in /v1) for your MoonshotAI (Kimi) OpenAI-compatible API. Docs: platform.kimi.ai",
    modelIdPlaceholder: "e.g. kimi-k2.6, moonshot-v1-8k",
    errorLabel: "MoonshotAI Compatible",
    hasApiType: true,
  },
};

const API_TYPE_OPTIONS = [
  { value: "chat", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
];

function AddCompatibleModal({ variant, isOpen, onClose, onCreated }) {
  const config = VARIANT_CONFIG[variant];
  const initialFormData = () => ({
    name: "",
    prefix: "",
    ...(config.hasApiType ? { apiType: "chat" } : {}),
    baseUrl: config.defaultBaseUrl,
    logo: "",
  });

  const [formData, setFormData] = useState(initialFormData);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);

  const resetModalState = () => {
    setFormData(initialFormData());
    setCheckKey("");
    setCheckModelId("");
    setValidationResult(null);
    setSubmitError("");
  };

  // Reset form and previous check/error state whenever the modal opens or variant changes,
  // without wiping a custom Base URL when toggling apiType.
  useEffect(() => {
    if (isOpen) {
      resetModalState();
    }
  }, [isOpen, variant]);

  const updateFormField = (patch) => {
    if (submitError) setSubmitError("");
    setFormData((prev) => ({ ...prev, ...patch }));
  };

  const handleSubmit = async () => {
    const cleanName = formData.name.trim();
    const cleanPrefix = formData.prefix.trim().replace(/^\/+|\/+$/g, "");
    const cleanBaseUrl = formData.baseUrl.trim();
    if (!cleanName || !cleanPrefix || !cleanBaseUrl) {
      setSubmitError("Name, Prefix, and Base URL are required.");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await fetch("/api/provider-nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: cleanName,
          prefix: cleanPrefix,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          baseUrl: cleanBaseUrl,
          type: config.type,
          brand: variant || undefined,
          logo: formData.logo,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.node) {
        onCreated(data.node);
        resetModalState();
      } else {
        setSubmitError(data?.error || `Failed to create ${config.errorLabel} node (${res.status})`);
      }
    } catch (error) {
      console.log(`Error creating ${config.errorLabel} node:`, error);
      setSubmitError(error?.message || `Network error while creating ${config.errorLabel} node`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: formData.baseUrl.trim(),
          apiKey: checkKey.trim(),
          type: config.type,
          ...(config.hasApiType ? { apiType: formData.apiType } : {}),
          modelId: checkModelId.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setValidationResult({ valid: false, error: data?.error || `Validation failed (${res.status})` });
      } else {
        setValidationResult(data);
      }
    } catch {
      setValidationResult({ valid: false, error: "Network error" });
    } finally {
      setValidating(false);
    }
  };

  const renderValidationResult = () => {
    if (!validationResult) return null;
    const { valid, error, method } = validationResult;
    if (valid) {
      return (
        <>
          <Badge variant="success">Valid</Badge>
          {method && (
            <span className="text-sm text-text-muted">(via inference test)</span>
          )}
        </>
      );
    }
    return (
      <div className="flex flex-col gap-1">
        <Badge variant="error">Invalid</Badge>
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    );
  };

  return (
    <Modal isOpen={isOpen} title={config.title} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <ProviderLogoField
          logo={formData.logo}
          onChange={(next) => updateFormField({ logo: next })}
        />
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => updateFormField({ name: e.target.value })}
          placeholder={config.namePlaceholder}
          hint="A friendly label for this node"
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => updateFormField({ prefix: e.target.value })}
          placeholder={config.prefixPlaceholder}
          hint="The provider prefix used in model IDs"
        />
        {config.hasApiType && (
          <Select
            label="API Type"
            options={API_TYPE_OPTIONS}
            value={formData.apiType}
            onChange={(e) => updateFormField({ apiType: e.target.value })}
          />
        )}
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => updateFormField({ baseUrl: e.target.value })}
          placeholder={config.defaultBaseUrl}
          hint={config.baseUrlHint}
        />
        <Input
          label="API Key (for Check)"
          type="password"
          value={checkKey}
          onChange={(e) => setCheckKey(e.target.value)}
        />
        <Input
          label="Model ID (optional)"
          value={checkModelId}
          onChange={(e) => setCheckModelId(e.target.value)}
          placeholder={config.modelIdPlaceholder}
          hint="If provider lacks /models endpoint, enter a model ID to validate via chat/completions instead."
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button
            onClick={handleValidate}
            disabled={!checkKey || validating || !formData.baseUrl.trim()}
            variant="secondary"
            className="w-full sm:w-auto"
          >
            {validating ? "Checking..." : "Check"}
          </Button>
          {renderValidationResult()}
        </div>
        {submitError && (
          <div
            role="alert"
            className="rounded-[10px] border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-500"
          >
            {submitError}
          </div>
        )}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            onClick={handleSubmit}
            fullWidth
            disabled={
              !formData.name.trim() ||
              !formData.prefix.trim() ||
              !formData.baseUrl.trim() ||
              submitting
            }
          >
            {submitting ? "Creating..." : "Create"}
          </Button>
          <Button onClick={onClose} variant="ghost" fullWidth>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

AddCompatibleModal.propTypes = {
  variant: PropTypes.oneOf(["openai", "anthropic", "moonshot"]).isRequired,
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func.isRequired,
};

export default AddCompatibleModal;
