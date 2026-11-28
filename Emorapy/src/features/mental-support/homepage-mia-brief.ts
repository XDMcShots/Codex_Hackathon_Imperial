import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const factsHeading = "## Product facts for the avatar";
const presenterHeading = "## Presenter behavior";
const maintenanceHeading = "## Maintenance";

export async function readHomepageMiaBrief() {
  try {
    const brief = await readFile(
      resolve("src/features/mental-support/homepage-avatar-product-brief.md"),
      "utf8",
    );
    const start = brief.indexOf(`\n${factsHeading}\n`) + 1;
    const presenter = brief.indexOf(`\n${presenterHeading}\n`);
    const end = brief.indexOf(`\n${maintenanceHeading}\n`);
    if (
      start <= 0 ||
      presenter <= start ||
      end <= presenter ||
      end - start > 8_000
    ) {
      return null;
    }

    const approvedContent = brief.slice(start, end).trim();
    return {
      approvedContent,
      productFacts: brief.slice(start + factsHeading.length, presenter).trim(),
      greeting: approvedContent.match(/^Suggested greeting: “([^”]+)”$/mu)?.[1],
    };
  } catch {
    return null;
  }
}

export function productQuestions(facts: string) {
  return facts
    .split(/^### /mu)
    .slice(1)
    .map((section) => {
      const [question, ...lines] = section.trim().split("\n");
      return {
        question: question ?? "",
        answer: lines.join("\n").trim(),
      };
    })
    .filter(({ question, answer }) => question && answer);
}
