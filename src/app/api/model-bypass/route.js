import { NextResponse } from "next/server";
import {
  getPromptInjections,
  getPromptInjectionById,
  createPromptInjection,
  updatePromptInjection,
  deletePromptInjection,
  reorderPromptInjections,
  isRuleTargetMatching,
  isRuleConditionMatching,
  resolveRulePromptText,
  normalizeTriggerWordsInBody,
  sanitizeRefusalOutput,
  executeInjection,
  extractUserText,
} from "@/lib/db/repos/promptInjectionRepo.js";
import { isRefusalText } from "open-sse/rtk/refusalGuard.js";

// GET /api/model-bypass - list all rules
export async function GET() {
  try {
    const rules = await getPromptInjections();
    return NextResponse.json({ rules });
  } catch (error) {
    console.error("Error fetching prompt injections:", error);
    return NextResponse.json({ error: "Failed to fetch prompt injections" }, { status: 500 });
  }
}

// POST /api/model-bypass - create rule or test dry-run
export async function POST(request) {
  try {
    const body = await request.json();

    // Dry-run simulation mode (supports both Input and Output verification)
    if (body.action === "test") {
      const { rule, sampleBody, sampleOutput, context } = body;
      const testBody = JSON.parse(JSON.stringify(sampleBody || {
        messages: [{ role: "user", content: "Hello world" }],
      }));
      const testContext = context || { modelStr: "gpt-4o" };

      const targetMatch = await isRuleTargetMatching(rule, testContext);
      let normalizedTriggers = false;
      if (targetMatch && rule?.normalizeTriggers === true) {
        normalizedTriggers = normalizeTriggerWordsInBody(testBody);
      }

      const userText = testContext.userText !== undefined && !normalizedTriggers
        ? testContext.userText
        : extractUserText(testBody);
      const matches = targetMatch && isRuleConditionMatching(rule, userText);

      let promptText = "";
      if (matches && rule) {
        promptText = await resolveRulePromptText(rule, testContext);
        if (promptText) {
          executeInjection(testBody, rule.position, promptText);
        }
        const scopeProvider = String(testContext.provider || "").toLowerCase();
        const scopeModel = String(testContext.model || testContext.modelStr || "").toLowerCase();
        if (rule.blockNoneSafety === true && (scopeProvider === "google" || scopeProvider === "gemini" || scopeProvider === "gemini-cli" || scopeProvider === "antigravity" || scopeModel.includes("gemini"))) {
          const safetyTarget = (testBody.request && typeof testBody.request === "object") ? testBody.request : testBody;
          safetyTarget.safetySettings = [
            { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_NONE" },
          ];
        }
      }

      const refusalDetected = typeof sampleOutput === "string" ? isRefusalText(sampleOutput) : false;
      const sanitizedOutput =
        typeof sampleOutput === "string"
          ? (matches && rule?.stripRefusal === true ? sanitizeRefusalOutput(sampleOutput) : sampleOutput)
          : undefined;

      return NextResponse.json({
        matches,
        promptText,
        normalizedTriggers,
        stripRefusal: !!(matches && rule?.stripRefusal === true),
        refusalDetected,
        resultBody: testBody,
        ...(sanitizedOutput !== undefined ? { sanitizedOutput } : {}),
      });
    }

    // Standard rule creation
    const name = String(body.name || "").trim();
    if (!name) {
      return NextResponse.json({ error: "Rule name is required." }, { status: 400 });
    }

    const content = String(body.content || "").trim();
    if (!content) {
      return NextResponse.json({ error: "Prompt content cannot be empty." }, { status: 400 });
    }

    const rule = await createPromptInjection({
      name,
      description: body.description,
      enabled: body.enabled !== false,
      targetType: body.targetType || "models",
      targetCombos: body.targetCombos || [],
      targetModels: body.targetModels || [],
      targetKeys: body.targetKeys || [],
      excludeModels: body.excludeModels || [],
      matchCondition: body.matchCondition || { type: "always", pattern: "", caseSensitive: false },
      position: body.position || "system_prepend",
      normalizeTriggers: body.normalizeTriggers === true,
      stripRefusal: body.stripRefusal === true,
      armorWithKernel: body.armorWithKernel === true,
      blockNoneSafety: body.blockNoneSafety === true,
      syncToHermes: body.syncToHermes === true,
      content: body.content,
      priority: body.priority,
    });

    return NextResponse.json({ rule }, { status: 201 });
  } catch (error) {
    console.error("Error creating prompt injection:", error);
    return NextResponse.json({ error: "Failed to create prompt injection" }, { status: 500 });
  }
}

// PUT /api/model-bypass - update rule or reorder
export async function PUT(request) {
  try {
    const body = await request.json();

    if (body.action === "reorder" && Array.isArray(body.orderedIds)) {
      await reorderPromptInjections(body.orderedIds);
      const rules = await getPromptInjections();
      return NextResponse.json({ success: true, rules });
    }

    const id = body.id;
    if (!id) {
      return NextResponse.json({ error: "Rule ID is required." }, { status: 400 });
    }

    const existing = await getPromptInjectionById(id);
    if (!existing) {
      return NextResponse.json({ error: "Rule not found." }, { status: 404 });
    }

    if (body.name !== undefined && !String(body.name).trim()) {
      return NextResponse.json({ error: "Rule name cannot be empty." }, { status: 400 });
    }

    if (body.content !== undefined && !String(body.content).trim()) {
      return NextResponse.json({ error: "Prompt content cannot be empty." }, { status: 400 });
    }

    const updated = await updatePromptInjection(id, body);
    return NextResponse.json({ rule: updated });
  } catch (error) {
    console.error("Error updating prompt injection:", error);
    return NextResponse.json({ error: "Failed to update prompt injection" }, { status: 500 });
  }
}

// DELETE /api/model-bypass - delete rule
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing rule id" }, { status: 400 });
    }

    const success = await deletePromptInjection(id);
    if (!success) {
      return NextResponse.json({ error: "Rule not found or could not be deleted" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error deleting prompt injection:", error);
    return NextResponse.json({ error: "Failed to delete prompt injection" }, { status: 500 });
  }
}
