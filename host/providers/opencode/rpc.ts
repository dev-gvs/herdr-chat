// The `opencode acp` child: shared JSON-RPC 2.0 stdio process (../jsonrpc.ts).
import { JsonRpcProcess, RpcError } from "../jsonrpc.ts";

export { RpcError as OpenCodeRpcError };
export type { ExitInfo, RequestId } from "../jsonrpc.ts";

export class OpenCodeProcess extends JsonRpcProcess {
  constructor(opts: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) {
    super({ ...opts, label: "OpenCode", jsonrpc: true });
  }
}
