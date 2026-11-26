import { describe, expect, it } from 'vitest'
import { createApiError } from '@/shared/api/client'
import {
  getErrorDisplayMessage,
  getMappedApiErrorMessage,
  getMappedKnownErrorMessage,
} from '@/shared/api/errorMessages'

describe('api error display messages', () => {
  it('maps command failure reasons without changing backend contract values', () => {
    const error = createApiError(504, 'Cloud RPC timeout', {
      status: 'error',
      message: 'Cloud RPC timeout: Edge did not respond within the allowed window',
      failureReason: 'cloud_rpc_timeout',
    })

    expect(getMappedApiErrorMessage(error)).toBe('Таймаут RPC в облаке.')
  })

  it('maps nested error codes from response data envelopes', () => {
    const error = createApiError(409, 'Email already registered', {
      status: 'error',
      data: {
        code: 'email_already_exists',
      },
    })

    expect(getMappedApiErrorMessage(error)).toBe('Аккаунт с таким email уже существует.')
  })

  it('maps known English backend messages before status fallbacks', () => {
    const error = createApiError(401, 'Account has been suspended', {
      status: 'error',
      message: 'Account has been suspended',
    })

    expect(getMappedApiErrorMessage(error)).toBe('Аккаунт заблокирован. Обратитесь в поддержку.')
  })

  it('uses status fallbacks for unknown API messages', () => {
    const error = createApiError(403, 'Access is blocked by policy', {
      status: 'error',
      message: 'Access is blocked by policy',
    })

    expect(getErrorDisplayMessage(error, 'Fallback')).toBe('Недостаточно прав для выполнения действия.')
  })

  it('preserves non-API local errors after known-message mapping', () => {
    expect(getMappedKnownErrorMessage('Version conflict - stale revision')).toBe(
      'Данные были изменены. Обновите страницу и повторите действие.',
    )
    expect(getErrorDisplayMessage(new Error('Runtime конструктора еще не готов.'), 'Fallback')).toBe(
      'Runtime конструктора еще не готов.',
    )
  })

  it('maps Cloud Delivery error codes to localized Russian messages', () => {
    const cases: Array<[number, string, string]> = [
      [400, 'invalid_config_payload', 'Некорректный формат конфигурации. Ожидается текст YAML.'],
      [400, 'missing_idempotency_key', 'Отсутствует заголовок Idempotency-Key. Обновите страницу и повторите попытку.'],
      [400, 'config_validation_failed', 'Ошибка валидации конфигурации YAML. Проверьте структуру и параметры файла.'],
      [404, 'operation_not_found', 'Операция применения конфигурации не найдена.'],
      [404, 'active_config_not_found', 'Активная конфигурация для объекта не найдена.'],
      [409, 'idempotency_conflict', 'Конфликт идемпотентности: ключ операции уже использован для другой конфигурации. Повторите отправку.'],
      [503, 'supervisor_unavailable', 'Сервис Edge Supervisor временно недоступен. Повторите попытку позже.'],
      [502, 'supervisor_error', 'Ошибка применения конфигурации на Edge Supervisor.'],
      [422, 'config_apply_rejected', 'Конфигурация отклонена сервисом Edge Supervisor.'],
    ]

    for (const [status, code, expectedMessage] of cases) {
      const error = createApiError(status, 'Raw English backend wording', {
        status: 'error',
        code,
        message: 'Raw English backend wording',
      })
      expect(getMappedApiErrorMessage(error)).toBe(expectedMessage)
    }
  })
})
