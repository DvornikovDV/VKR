import React, { useState, useEffect } from 'react'
import { useEdgeConfigUpload } from '../hooks/useEdgeConfigUpload'

interface EdgeConfigModalProps {
  edgeId: string
  edgeName: string
  isOpen: boolean
  onClose: () => void
}

export function EdgeConfigModal({
  edgeId,
  edgeName,
  isOpen,
  onClose,
}: EdgeConfigModalProps) {
  const [yamlContent, setYamlContent] = useState('')
  const { state: uploadState, submit: onSubmit, reset: onReset } = useEdgeConfigUpload(edgeId)

  useEffect(() => {
    if (isOpen) {
      setYamlContent('')
      onReset()
    }
  }, [isOpen, onReset])

  if (!isOpen) {
    return null
  }

  const isLoading = uploadState.status === 'submitting' || uploadState.status === 'polling'

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = (event) => {
      const content = event.target?.result
      if (typeof content === 'string') {
        setYamlContent(content)
      }
    }
    reader.readAsText(file)
    
    // Reset file input so the same file can be selected again if needed
    e.target.value = ''
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex w-full max-w-2xl flex-col rounded-lg border border-[var(--color-surface-border)] bg-[var(--color-surface-100)] p-6 shadow-xl">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">Настройка {edgeName}</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#94a3b8] hover:text-white"
          >
            ✕
          </button>
        </header>

        <div className="mb-4">
          <label className="mb-2 block text-sm font-medium text-[#cbd5e1]">
            Выберите файл конфигурации (.yaml)
          </label>
          <input
            type="file"
            accept=".yaml,.yml"
            onChange={handleFileChange}
            disabled={isLoading}
            className="block w-full text-sm text-[#cbd5e1] file:mr-4 file:rounded-md file:border-0 file:bg-[var(--color-surface-200)] file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-[var(--color-surface-300)] disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </div>

        <div className="mb-4 flex-1">
          <label className="mb-2 block text-sm font-medium text-[#cbd5e1]">
            Содержимое конфигурации
          </label>
          <textarea
            value={yamlContent}
            onChange={(e) => setYamlContent(e.target.value)}
            disabled={isLoading}
            className="h-64 w-full rounded-md border border-[var(--color-surface-border)] bg-[var(--color-surface-200)] p-3 text-sm text-white font-mono placeholder:text-[#64748b] focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
            placeholder="Вставьте конфигурацию или выберите файл..."
          />
        </div>

        {uploadState.status === 'error' && (
          <div className="mb-4 rounded-md border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 p-3 text-sm text-[var(--color-danger)]">
            <p className="font-semibold">Ошибка</p>
            <p>{uploadState.message}</p>
          </div>
        )}

        {uploadState.status === 'success' && (
          <div className="mb-4 rounded-md border border-green-500/40 bg-green-500/10 p-3 text-sm text-green-500">
            <p>Конфигурация успешно применена (Ревизия: {uploadState.revision})</p>
          </div>
        )}

        {isLoading && (
          <div className="mb-4 text-sm text-blue-400">
            {uploadState.status === 'submitting' ? 'Отправка...' : 'Применение конфигурации (ожидание)...'}
          </div>
        )}

        <footer className="mt-2 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-4 py-2 text-sm font-medium text-[#94a3b8] hover:bg-[var(--color-surface-200)] hover:text-white"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => onSubmit(yamlContent)}
            disabled={isLoading || !yamlContent.trim()}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Применить
          </button>
        </footer>
      </div>
    </div>
  )
}
