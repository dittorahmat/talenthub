import { CircuitBreaker, CircuitOpenError } from '../utils/circuitBreaker'
import { buildWhatsAppUrl, normalizeE164Phone } from '../utils/outreach'

export interface WhatsAppSendOptions {
  phone: string
  message: string
  gatewayUrl?: string
  apiKey?: string
  fetchFn?: typeof fetch
  circuitBreaker?: CircuitBreaker
  timeoutMs?: number
}

export interface WhatsAppSendResult {
  sent: boolean
  mode: 'gateway' | 'deeplink'
  link: string
  error?: string
}

/**
 * Sends a WhatsApp message via configured external gateway protected by
 * CircuitBreaker and timeout, or falls back to a wa.me deep link.
 */
export async function sendWhatsAppMessage(
  options: WhatsAppSendOptions,
): Promise<WhatsAppSendResult> {
  const cleanPhone = normalizeE164Phone(options.phone)
  const link = buildWhatsAppUrl({ phone: options.phone, candidateName: '', customMessage: options.message }) ?? ''
  const gatewayUrl = options.gatewayUrl ?? process.env.WHATSAPP_GATEWAY_URL

  if (!gatewayUrl) {
    return { sent: false, mode: 'deeplink', link }
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 10_000
  const breaker =
    options.circuitBreaker ??
    new CircuitBreaker({
      serviceName: 'whatsapp-gateway',
      failureThreshold: 3,
      resetTimeoutMs: 30_000,
      callTimeoutMs: timeoutMs,
    })

  try {
    await breaker.execute(async () => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      const apiKey = options.apiKey ?? process.env.WHATSAPP_API_KEY
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }

      const res = await fetchFn(gatewayUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          phone: cleanPhone,
          message: options.message,
        }),
      })

      if (!res.ok) {
        throw new Error(`WhatsApp gateway error: HTTP ${res.status}`)
      }
    }, timeoutMs)

    return { sent: true, mode: 'gateway', link }
  } catch (err) {
    if (err instanceof CircuitOpenError) {
      throw err
    }
    const errMsg = err instanceof Error ? err.message : 'WhatsApp gateway failed'
    return { sent: false, mode: 'deeplink', link, error: errMsg }
  }
}
