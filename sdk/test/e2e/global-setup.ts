import { type ChildProcess, spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { TestProject } from "vitest/node"
import { anvilKeys, bundlerPort, entryPointAddress, rpcPort } from "./stack"

const sdkDir = resolve(import.meta.dirname, "../..")
const sliceWalletDir = resolve(
  process.env.SLICE_WALLET_DIR ?? resolve(sdkDir, "../experiments/slice-kernel/.slice-wallet")
)
const contractsDir = resolve(sliceWalletDir, "packages/contracts")
const logDir = resolve(process.env.E2E_LOG_DIR ?? resolve(sdkDir, ".cache/e2e"))
const forgeDir = resolve(sdkDir, ".cache/forge")

const isListening = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host: "127.0.0.1", port })
    socket.once("connect", () => done(socket.end() !== undefined))
    socket.once("error", () => done(false))
  })

const startLogged = (name: string, command: string, args: string[], cwd = sdkDir) => {
  const fd = openSync(resolve(logDir, `${name}.log`), "w")
  const child = spawn(command, args, { cwd, detached: true, stdio: ["ignore", fd, fd] })
  closeSync(fd)
  return child
}

const waitForLog = async (name: string, child: ChildProcess, pattern: RegExp) => {
  for (let i = 0; i < 600; i++) {
    if (pattern.test(readFileSync(resolve(logDir, `${name}.log`), "utf8"))) return
    if (child.exitCode !== null) break
    await sleep(100)
  }
  throw new Error(`${name} did not start; see ${resolve(logDir, `${name}.log`)}`)
}

const stopGroup = async (child: ChildProcess) => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((done) => child.once("exit", done))
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    try {
      process.kill(-child.pid, signal)
    } catch {
      return
    }
    if (await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)])) return
  }
}

const seed = (sourceRpc: string) =>
  new Promise<void>((done, fail) => {
    const forge = spawn(
      "forge",
      [
        "script",
        "./script/SeedKernel.s.sol:SeedKernelScript",
        "--rpc-url",
        `http://127.0.0.1:${rpcPort}`,
        "--broadcast",
        "--unlocked",
        "--sender",
        "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        "--no-storage-caching",
        "--slow",
        "-vv"
      ],
      {
        cwd: contractsDir,
        env: {
          ...process.env,
          FOUNDRY_BROADCAST: resolve(forgeDir, "broadcast"),
          FOUNDRY_CACHE_PATH: resolve(forgeDir, "cache"),
          FOUNDRY_DYNAMIC_TEST_LINKING: "false",
          FOUNDRY_OUT: resolve(forgeDir, "out"),
          KERNEL_V4_RELEASE_MANIFEST_JSON: readFileSync(
            resolve(contractsDir, "deployments/kernel-v0.4.0.json"),
            "utf8"
          ),
          SEED_KERNEL_LOCAL_RPC: `http://127.0.0.1:${rpcPort}`,
          SEED_KERNEL_SOURCE_RPC: sourceRpc
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    let output = ""
    forge.stdout.on("data", (chunk) => (output += chunk))
    forge.stderr.on("data", (chunk) => (output += chunk))
    forge.once("error", fail)
    forge.once("exit", (code) => {
      writeFileSync(resolve(logDir, "seed.log"), output.replaceAll(sourceRpc, "<redacted>"))
      code === 0 ? done() : fail(new Error(`SeedKernel failed (${code}); see ${resolve(logDir, "seed.log")}`))
    })
  })

export default async function setup({ provide }: TestProject) {
  const sourceRpc = process.env.SEED_KERNEL_SOURCE_RPC
  if (!sourceRpc)
    throw new Error("SEED_KERNEL_SOURCE_RPC (a Base RPC URL) is required: SeedKernel copies EntryPoint from Base.")
  for (const port of [rpcPort, bundlerPort])
    if (await isListening(port)) throw new Error(`Port ${port} is already in use.`)
  mkdirSync(logDir, { recursive: true })

  const children: ChildProcess[] = []
  const killNow = () => {
    for (const child of children)
      if (child.pid !== undefined && child.exitCode === null)
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {}
  }
  process.once("exit", killNow)
  const teardown = async () => {
    for (const child of children.reverse()) await stopGroup(child)
    process.off("exit", killNow)
  }

  try {
    const anvil = startLogged("anvil", "anvil", [
      "--host", "127.0.0.1", "--port", String(rpcPort), "--chain-id", "31337"
    ])
    children.push(anvil)
    await waitForLog("anvil", anvil, /Listening on 127\.0\.0\.1:/)

    await seed(sourceRpc)

    const alto = startLogged("alto", resolve(sdkDir, "node_modules/.bin/alto"), [
      "--entrypoints", entryPointAddress,
      "--executor-private-keys", anvilKeys.executor,
      "--utility-private-key", anvilKeys.utility,
      "--rpc-url", `http://127.0.0.1:${rpcPort}`,
      "--port", String(bundlerPort),
      "--safe-mode", "false",
      ...(process.env.E2E_EIP7623 === "1" ? ["--supports-eip7623", "true"] : [])
    ])
    children.push(alto)
    await waitForLog("alto", alto, /Server listening at/)
  } catch (error) {
    await teardown()
    throw error
  }

  provide("logDir", logDir)
  return teardown
}

declare module "vitest" {
  export interface ProvidedContext {
    logDir: string
  }
}
