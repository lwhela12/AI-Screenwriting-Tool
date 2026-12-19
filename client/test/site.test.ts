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
    tour.close = () => {
      tour.open = false
      tour.dispatchEvent(new Event('close'))
    }
    await import('../../site/site')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('starts at the beat board and never advances automatically', () => {
    get('#start').click()
    expect(get('#scene-title').textContent).toBe('Beat Board')
    expect(get('#counter').textContent).toBe('1 / 5')
    expect(get<HTMLButtonElement>('#back').disabled).toBe(true)
    vi.advanceTimersByTime(60000)
    expect(get('#scene-title').textContent).toBe('Beat Board')
  })

  it('navigates with buttons and arrows, and finishes at the last step', () => {
    get('#start').click()
    get('#tour').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(get('#counter').textContent).toBe('1 / 5')
    get('#next').click()
    expect(get('#counter').textContent).toBe('2 / 5')
    get('#back').click()
    expect(get('#counter').textContent).toBe('1 / 5')
    for (let i = 0; i < 4; i++)
      get('#tour').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(get('#counter').textContent).toBe('5 / 5')
    expect(get('#next span').textContent).toBe('Finish')
    expect(get('#next').getAttribute('aria-label')).toBe('Finish')
    get('#tour').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(get('#counter').textContent).toBe('5 / 5')
    get('#next').click()
    expect(get<HTMLDialogElement>('#tour').open).toBe(false)
  })

  it('opens direct tour buttons at the matching feature', () => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-tour]')]
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      button.click()
      expect(get<HTMLDialogElement>('#tour').open).toBe(true)
      expect(get<HTMLImageElement>('#full img').src).toMatch(
        new RegExp(`${button.dataset.tour}\\.webp$`),
      )
      get('#exit').click()
    }
  })

  it('enlarges the selected preview and retains its zoom link', () => {
    const step = document.querySelectorAll<HTMLDetailsElement>('.steps details')[1]
    step.open = true
    step.dispatchEvent(new Event('toggle'))
    get('#enlarge').click()
    expect(get('#counter').textContent).toBe('2 / 5')
    expect(get<HTMLAnchorElement>('#full').href).toBe(get<HTMLImageElement>('#full img').src)
  })

  it('links to a private invite request without enrolling the visitor', () => {
    expect(get('.access').textContent).toContain('invite-only')
    expect(get('.access a').getAttribute('href')).toBe('#invite')
    const request = new URL(get<HTMLAnchorElement>('#invite .request').href)
    expect(request.protocol).toBe('mailto:')
    expect(request.pathname).toBe('savedyouaseatstudios@gmail.com')
    expect(request.searchParams.get('subject')).toBe('Pica AI invite request')
    expect(get('#invite .inbox').textContent).toBe(request.pathname)
  })

  it('opens the cloud sharing answer directly', () => {
    get('a[href="#privacy"]').click()
    expect(get<HTMLDetailsElement>('#privacy').open).toBe(true)
  })
})
