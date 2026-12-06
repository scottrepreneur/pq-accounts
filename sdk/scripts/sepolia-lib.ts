import { type ChildProcess, spawn } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { type Address, getAbiItem, type Hash, type Hex, type PublicClient } from "viem"
import { type BundlerClient, entryPoint09Abi, type SmartAccount, type UserOperation } from "viem/account-abstraction"

export const sdkDir = resolve(import.meta.dirname, "..")
export const outDir = resolve(sdkDir, ".cache/sepolia")
mkdirSync(outDir, { recursive: true })

export const env = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required.`)
  return value
}

const secrets = (process.env.REDACT ?? "").split(" ").filter((s) => s.length > 8)
export const redact = (text: string) => secrets.reduce((out, secret) => out.replaceAll(secret, "<redacted>"), text)
export const errorText = (error: unknown) =>
  redact(error instanceof Error ? ((error as { details?: string }).details ?? error.message) : String(error))

export const toJson = (value: unknown) =>
  JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v))

export const createRecorder = (file: string, { truncate }: { truncate: boolean }) => {
  if (truncate) writeFileSync(file, "")
  return (entry: Record<string, unknown>) => {
    const line = redact(toJson(entry))
    appendFileSync(file, `${line}\n`)
    console.info(line)
  }
}

/**
 * Alto snapshot with Glamsterdam support (installed as `alto-glamsterdam`);
 * `--max-block-range 9` keeps eth_getLogs inside Alchemy's free-tier 10-block
 * limit, and a short block-number cache lets receipt lookups see new blocks.
 */
export const startAlto = async ({ entryPoint, label, safeMode }: { entryPoint: Address; label: string; safeMode: boolean }) => {
  const log = resolve(outDir, `alto-${label}.log`)
  writeFileSync(log, "")
  const alto: ChildProcess = spawn(
    process.execPath,
    [
      resolve(sdkDir, "node_modules/alto-glamsterdam/esm/cli/alto.js"),
      "--entrypoints", entryPoint,
      "--port", "4337",
      "--safe-mode", String(safeMode),
      "--refilling-wallets", "false",
      "--block-time", "12000",
      "--max-block-range", "9",
      "--block-number-cache-ttl", "2000",
      "--glamsterdam-enabled", "true",
      "--supports-eip7623", "true"
    ],
    { cwd: sdkDir, detached: true, stdio: ["ignore", "pipe", "pipe"] }
  )
  let output = ""
  const onData = (chunk: Buffer) => {
    const text = redact(chunk.toString())
    output += text
    appendFileSync(log, text)
  }
  alto.stdout?.on("data", onData)
  alto.stderr?.on("data", onData)
  const isListening = () =>
    fetch("http://127.0.0.1:4337", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })
    }).then((response) => response.ok, () => false)
  let listening = false
  for (let i = 0; i < 1800 && !listening; i++) {
    if (alto.exitCode !== null) throw new Error(`Alto exited; see ${log}`)
    listening = /Server listening at/.test(output) || (await isListening())
    if (!listening) await sleep(100)
  }
  if (!listening) throw new Error(`Alto did not start; see ${log}`)
  const stop = () => {
    if (alto.pid !== undefined && alto.exitCode === null)
      try {
        process.kill(-alto.pid, "SIGTERM")
      } catch {}
  }
  process.once("exit", stop)
  return stop
}

const userOperationEvent = getAbiItem({ abi: entryPoint09Abi, name: "UserOperationEvent" })

/** Finds a UserOperationEvent by scanning blocks in 9-block getLogs ranges, bypassing the bundler's receipt lookup. */
export const waitForUserOperationEvent = async ({
  client,
  entryPoint,
  fromBlock,
  hash,
  timeoutMs = 300_000
}: {
  client: PublicClient
  entryPoint: Address
  fromBlock: bigint
  hash: Hash
  timeoutMs?: number
}) => {
  const deadline = Date.now() + timeoutMs
  let from = fromBlock
  while (Date.now() < deadline) {
    const latest = await client.getBlockNumber({ cacheTime: 0 })
    while (from <= latest) {
      const to = from + 8n < latest ? from + 8n : latest
      const [log] = await client.getLogs({
        address: entryPoint,
        event: userOperationEvent,
        args: { userOpHash: hash },
        fromBlock: from,
        toBlock: to,
        strict: true
      })
      if (log !== undefined)
        return { event: log.args, receipt: await client.getTransactionReceipt({ hash: log.transactionHash }) }
      from = to + 1n
    }
    await sleep(4_000)
  }
  throw new Error(`No UserOperationEvent for ${hash} within ${timeoutMs / 1000}s.`)
}

/** Prepares, signs and sends a UserOperation through a bundler, then waits for it on-chain. */
export const sendThroughBundler = async ({
  account,
  bundler,
  calls,
  client,
  entryPoint,
  fees
}: {
  account: SmartAccount
  bundler: BundlerClient
  calls: readonly { to: Address; value?: bigint; data?: Hex }[]
  client: PublicClient
  entryPoint: Address
  fees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
}) => {
  const fromBlock = await client.getBlockNumber({ cacheTime: 0 })
  const { account: _, ...prepared } = (await bundler.prepareUserOperation({
    account,
    calls: [...calls],
    ...(fees ?? {})
  })) as UserOperation<"0.9"> & { account: unknown }
  const userOperation = { ...prepared, signature: await account.signUserOperation(prepared) } as UserOperation<"0.9">
  const hash = await bundler.sendUserOperation({ ...userOperation, entryPointAddress: entryPoint })
  return { hash, userOperation, ...(await waitForUserOperationEvent({ client, entryPoint, fromBlock, hash })) }
}
