// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, mockFetch } from '../../tests/helpers/dom.jsx';
import { NightsArchivePage } from './NightsArchivePage';

describe('NightsArchivePage', () => {
  it('says why when the archive will not load, instead of loading forever', async () => {
    mockFetch({
      '/api/login': { body: { authenticated: true } },
      '/api/nights': { status: 500, body: { error: 'Something went wrong on our end.' } },
    });
    render(<NightsArchivePage nav={vi.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/went wrong/);
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByRole('button', { name: /back to board/i })).toBeTruthy();
  });
});
