// Checks a local reviewer's stdout before it is saved, with the same schema check the gate uses.
import { validateFindingsDocument } from "@krackenberg/factory-core";

/** Throws unless stdout is one findings document the gate will accept. */
export function checkReport(name, stdout) {
  validateFindingsDocument(JSON.parse(stdout), name);
  return stdout;
}
