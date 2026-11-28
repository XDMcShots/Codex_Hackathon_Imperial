import type { EmorapyDatabase } from "@/server/data/database";
import { modelExecutionReceipts } from "@/server/data/schema";
import {
  modelExecutionReceiptSchema,
  type ModelExecutionReceiptWriter,
} from "@/server/ai/runtime/model-execution-receipt";

export function createDatabaseModelExecutionReceiptWriter(
  database: EmorapyDatabase,
): ModelExecutionReceiptWriter {
  return {
    async write(rawReceipt) {
      const receipt = modelExecutionReceiptSchema.parse(rawReceipt);
      await database.insert(modelExecutionReceipts).values(receipt);
    },
  };
}
