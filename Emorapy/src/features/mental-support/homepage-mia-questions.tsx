import { productQuestions, readHomepageMiaBrief } from "./homepage-mia-brief";
import styles from "./homepage.module.css";

function emphasize(text: string) {
  return text
    .split(/\*\*([^*]+)\*\*/u)
    .map((part, index) =>
      index % 2 ? <strong key={index}>{part}</strong> : part,
    );
}

export async function readHomepageMiaQuestions() {
  const brief = await readHomepageMiaBrief();
  return brief ? productQuestions(brief.productFacts) : [];
}

export function HomepageMiaQuestions({
  questions,
}: {
  questions: Awaited<ReturnType<typeof readHomepageMiaQuestions>>;
}) {
  return (
    <section
      id="mia-product-questions"
      className={styles.productQuestions}
      aria-labelledby="mia-questions-heading"
      tabIndex={-1}
    >
      <h2 id="mia-questions-heading">Product questions</h2>
      {questions.map(({ question, answer }, index) => (
        <details key={question} open={index === 0}>
          <summary>{question}</summary>
          {answer.split(/\n{2,}/u).map((paragraph) => {
            const lines = paragraph.split("\n");
            return lines.every((line) => line.startsWith("- ")) ? (
              <ul key={paragraph}>
                {lines.map((line) => (
                  <li key={line}>{emphasize(line.slice(2))}</li>
                ))}
              </ul>
            ) : (
              <p key={paragraph}>{emphasize(paragraph)}</p>
            );
          })}
        </details>
      ))}
    </section>
  );
}
