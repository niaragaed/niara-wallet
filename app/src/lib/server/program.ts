// The deployed program's capabilities, read once per server instance (lib/program-version.ts). The
// relayer refuses a transaction that needs an instruction the program lacks, and GET /api/program
// tells the client so before it asks the owner to sign.
import "server-only";
import { createProgramReader, readProgramInfo, type ProgramInfo } from "../program-version.ts";
import { serverConnection } from "./env.ts";

const reader = createProgramReader(() => readProgramInfo(serverConnection()));

/** The deployed program, read at most once per server instance (again after a few minutes while it lacks something the app needs). */
export const serverProgramInfo = (): Promise<ProgramInfo> => reader.info();
