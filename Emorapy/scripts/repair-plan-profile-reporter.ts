import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
} from "@playwright/test/reporter";

export default class RepairPlanProfileReporter implements Reporter {
  private tests: TestCase[] = [];

  onBegin(_config: FullConfig, suite: Suite) {
    this.tests = suite.allTests();
  }

  async onEnd(result: FullResult): Promise<{ status: "failed" } | undefined> {
    if (result.status !== "passed") return undefined;
    const incomplete = this.tests.filter(
      (test) =>
        test.outcome() !== "expected" ||
        test.expectedStatus !== "passed" ||
        test.results.length !== 1 ||
        test.results[0]?.status !== "passed",
    );
    if (this.tests.length === 0 || incomplete.length > 0) {
      console.error(
        `Repair Plan profile did not execute cleanly: ${this.tests.length} selected, ${incomplete.length} skipped, retried or non-passing.`,
      );
      return { status: "failed" };
    }
    return undefined;
  }
}
