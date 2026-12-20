import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CompletedResponse, ReviewResponse } from "../src/contract/index.js";
import { reviewStory } from "../src/review/index.js";
import { analysisReply, baseDeps, designFromPrompt, kindOf, scriptedClient, type Handler, type ItemSpec } from "./design-fixtures.js";

/**
 * Round 3 regressed on the real run (coverage 96% -> 58%): the model declared testable criteria as coverage gaps and ignored
 * the repair that asked for items. loan-eligibility is the real story: its AC-3 ("700 or more") and AC-4 ("600 to 699") were
 * gapped as "conflicts with the rejection rules", and AC-3 was not even flagged, because the router sees no limit in it.
 */

const loan = JSON.parse(readFileSync(new URL("../examples/loan-eligibility.json", import.meta.url), "utf8")) as Record<string, unknown>;
const request = { ...loan, mode: "cases", casesInput: { closed: true } };
const completed = (response: ReviewResponse): CompletedResponse => {
  expect(response.status).toBe("completed");
  return response as CompletedResponse;
};

const story = { kind: "story" } as const;
const ac = (n: number) => ({ kind: "acceptance_criterion", id: `AC-${n}` }) as const;
const spec = (kind: string, technique: string, sourceRefs: object[], description: string, group?: string): ItemSpec => ({ kind, technique, sourceRefs, description, ...(group === undefined ? {} : { group }) });
const conflict = "The approval outcome conflicts with the age and income rejection rules, and no precedence has been settled.";
const gap = (n: number) => ({ sourceRef: ac(n), reason: conflict });

/** What the v3 model returned: boundaries for AC-1, AC-2 and AC-5, a decision table, and AC-3 / AC-4 moved to gaps. */
const FIRST_REPLY: ItemSpec[] = [
  spec("main_flow", "acceptance_criteria_based", [story], "An eligible applicant is pre-screened automatically"),
  spec("boundary", "boundary_value_analysis", [ac(1)], "An applicant aged exactly 21 is not rejected", "age 21"),
  spec("boundary", "boundary_value_analysis", [ac(1)], "An applicant aged 20 is rejected", "age 21"),
  spec("boundary", "boundary_value_analysis", [ac(2)], "A monthly income of exactly 1000 is not rejected", "income 1000"),
  spec("boundary", "boundary_value_analysis", [ac(2)], "A monthly income of 999 is rejected", "income 1000"),
  spec("boundary", "boundary_value_analysis", [ac(5)], "A credit score of 599 is rejected", "score 600"),
  spec("boundary", "boundary_value_analysis", [ac(5)], "A credit score of 600 is not rejected", "score 600"),
  spec("decision_rule", "decision_table", [ac(1), ac(2)], "Age 21 or more and income 1000 or more: not rejected by the basic rules"),
  spec("decision_rule", "decision_table", [ac(1), ac(2)], "Age under 21 or income below 1000: rejected"),
];
const REPAIR_ITEMS: ItemSpec[] = [
  spec("acceptance", "acceptance_criteria_based", [ac(3)], "A credit score of 700 or more is approved"),
  spec("acceptance", "acceptance_criteria_based", [ac(4)], "A credit score from 600 to 699 goes to manual review"),
];

describe("a testable criterion declared as a gap: the repair is concrete and mechanical", () => {
  it("is not even needed to be flagged by a limit word: a bare number makes a criterion testable (AC-3, '700 or more')", async () => {
    let repairMessage = "";
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FIRST_REPLY, { coverageGaps: [gap(3), gap(4)] });
      if (kind === "targeted") {
        repairMessage = call.messages[call.messages.length - 1]!.content;
        return analysisReply(REPAIR_ITEMS);
      }
      return designFromPrompt(call);
    };
    const { client, calls } = scriptedClient(handler);
    const response = completed(await reviewStory(request, baseDeps(client)));

    expect(calls.map(kindOf)).toEqual(["analysis", "targeted", "design"]);
    // Both criteria are named by id and as written, with one instruction for each: exactly one item citing it, no gap.
    expect(repairMessage).toContain('AC-3: "Applicants with a credit score of 700 or more are approved."');
    expect(repairMessage).toContain('AC-4: "Applicants with a credit score from 600 to 699 go to manual review."');
    expect(repairMessage).toContain("emit exactly ONE new coverage item");
    expect(repairMessage).toContain('sourceRefs [{"kind":"acceptance_criterion","id":"<that id>"}]');
    expect(repairMessage).toContain('in "assumptions", not in a gap');
    expect(repairMessage).toContain("Do NOT return a coverage gap");
    expect(repairMessage).not.toContain('AC-1: "');
    // The model obeyed: the gaps are withdrawn by the program (the repair did not repeat or drop them), nothing is uncovered.
    expect(response.coverageGaps).toEqual([]);
    const cited = new Set(response.meta.coverageItems!.flatMap((entry) => entry.sourceRefs.map((ref) => ref.id)));
    expect(cited.has("AC-3") && cited.has("AC-4")).toBe(true);
    expect(response.meta.coverage).toMatchObject({ status: "complete", mainFlowCovered: true });
    expect(response.meta.repairs).toBe(1);
  });

  it("withdraws the gap in code even when the model repeats it while adding the item", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FIRST_REPLY, { coverageGaps: [gap(3), gap(4)] });
      if (kind === "targeted") return analysisReply(REPAIR_ITEMS, { coverageGaps: [gap(3), gap(4)] });
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(request, baseDeps(client)));
    expect(response.coverageGaps).toEqual([]);
    expect(response.meta.coverage!.status).toBe("complete");
  });

  it("moves the open question to the assumptions the repair declares", async () => {
    const handler: Handler = (call) => {
      const kind = kindOf(call);
      if (kind === "analysis") return analysisReply(FIRST_REPLY, { coverageGaps: [gap(3), gap(4)] });
      if (kind === "targeted") return analysisReply(REPAIR_ITEMS, { assumptions: [{ id: "A-901", statement: "The age and income rejections take precedence over the score bands.", sourceRef: ac(3) }] });
      return designFromPrompt(call);
    };
    const { client } = scriptedClient(handler);
    const response = completed(await reviewStory(request, baseDeps(client)));
    expect(response.assumptions.map((entry) => entry.id)).toContain("A-901");
  });

  it("when the model never obeys, the criteria stay gaps and the result is partial with the failed check: never silently uncovered", async () => {
    for (const disobedient of [analysisReply([]), analysisReply([], { coverageGaps: [gap(3), gap(4)] }), analysisReply([spec("acceptance", "acceptance_criteria_based", [ac(1)], "Age again")])]) {
      const handler: Handler = (call) => {
        const kind = kindOf(call);
        if (kind === "analysis") return analysisReply(FIRST_REPLY, { coverageGaps: [gap(3), gap(4)] });
        return kind === "targeted" ? disobedient : designFromPrompt(call);
      };
      const { client, calls } = scriptedClient(handler);
      const response = completed(await reviewStory(request, baseDeps(client)));

      // ONE repair, never a second: the extra call is bounded.
      expect(calls.filter((call) => kindOf(call) === "targeted")).toHaveLength(1);
      expect(response.meta.coverage!.status).toBe("partial");
      const failed = response.meta.coverage!.failedChecks!.join("\n");
      expect(failed).toContain("criterion_declared_gap_but_testable");
      expect(failed).toContain("AC-3");
      expect(failed).toContain("AC-4");
      expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toEqual(["AC-3", "AC-4"]);
      expect(response.meta.repairs).toBe(1);
    }
  });

  it("does not repair a gap on a criterion with no number and no rule (the login-ambiguous key: AC-1 and AC-4 are gaps)", async () => {
    const login = { ...(JSON.parse(readFileSync(new URL("../examples/login-ambiguous.json", import.meta.url), "utf8")) as Record<string, unknown>), mode: "cases", casesInput: { closed: true } };
    const items = [
      spec("main_flow", "acceptance_criteria_based", [story], "Cubrir el inicio de sesión"),
      spec("boundary", "boundary_value_analysis", [ac(2)], "El intento anterior al bloqueo", "bloqueo"),
      spec("boundary", "boundary_value_analysis", [ac(2)], "El intento que bloquea", "bloqueo"),
      spec("boundary", "boundary_value_analysis", [ac(3)], "A los 30 minutos", "30 minutos"),
      spec("boundary", "boundary_value_analysis", [ac(3)], "Después de 30 minutos", "30 minutos"),
    ];
    const { client, calls } = scriptedClient((call) => (kindOf(call) === "analysis" ? analysisReply(items, { coverageGaps: [gap(1), gap(4)] }) : designFromPrompt(call)));
    const response = completed(await reviewStory(login, baseDeps(client)));
    expect(calls.map(kindOf)).toEqual(["analysis", "design"]);
    expect(response.coverageGaps.map((entry) => entry.sourceRef.id)).toEqual(["AC-1", "AC-4"]);
  });
});
