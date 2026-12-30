import { invoke } from "@tauri-apps/api/core"

export function rpc<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>("notebook", { op, args })
}
export function readSetting<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem("nf:" + key) ?? "null") ?? fallback
  } catch {
    return fallback
  }
}
export function persist(key: string, value: unknown) {
  localStorage.setItem("nf:" + key, JSON.stringify(value))
}
export function uploadData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
