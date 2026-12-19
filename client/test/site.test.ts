import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import html from '../../docs/index.html?raw'

const get = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!

describe('Pica site', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules()
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    )
    document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
    const tour = get<HTMLDialogElement>('#tour')
    tour.showModal = () => {
      tour.open = true
    }
    await import('../../site/site')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('moves through the workflow once, stopping on the export', () => {
    get('#start').click()
    expect(get('#scene-title').textContent).toBe('Beat Board')
    vi.advanceTimersByTime(8500)
    expect(get('#scene-title').textContent).toBe('Outline')
    vi.advanceTimersByTime(8500 * 5)
    expect(get('#scene-title').textContent).toBe('Drafts & Export')
    expect(get('#playback').getAttribute('aria-label')).toBe('Play tour')
    expect(get<HTMLImageElement>('#full img').src).toMatch(/export\.webp$/)
  })

  it('pauses on manual navigation and wraps between the first and last views', () => {
    get('#start').click()
    get('#tour').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(get('#scene-title').textContent).toBe('Drafts & Export')
    get('#next').click()
    vi.advanceTimersByTime(20000)
    expect(get('#scene-title').textContent).toBe('Beat Board')
    expect(get('#playback').getAttribute('aria-label')).toBe('Play tour')
  })

  it('opens the cloud sharing answer directly', () => {
    get('a[href="#privacy"]').click()
    expect(get<HTMLDetailsElement>('#privacy').open).toBe(true)
  })
})
