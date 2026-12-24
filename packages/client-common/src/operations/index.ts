import { Group } from "@magnitudedev/effect-query";
import { Application } from "./application";
import { Changes } from "./changes";
import { Configuration } from "./configuration";
import { Connection } from "./connection";
import { Connections } from "./connections";
import { Files } from "./files";
import { HuggingFace } from "./hugging-face";
import { Models } from "./models";
import { Computer } from "./computer";
import { Session } from "./session";
import { Skills } from "./skills";

export const AcnQueries = Group.make({
  Session,
  Application,
  Connection,
  Connections,
  Models,
  Files,
  Changes,
  Configuration,
  HuggingFace,
  Computer,
  Skills,
});
export {
  Session,
  Application,
  Changes,
  Computer,
  Configuration,
  Connection,
  Connections,
  Files,
  HuggingFace,
  Models,
  Skills,
};
