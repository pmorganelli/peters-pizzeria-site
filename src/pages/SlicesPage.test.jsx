// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, mockFetch } from '../../tests/helpers/dom.jsx';
import { SlicesPage } from './SlicesPage';

const mount = () => render(<SlicesPage nav={vi.fn()} openLightbox={vi.fn()} isAdmin={false} />);
beforeEach(() => localStorage.clear());

describe('SlicesPage — an empty wall', () => {
  it('invites the first post when there really are none', async () => {
    mockFetch({ '/api/slices': { body: { slices: [] } } });
    mount();
    expect(await screen.findByText(/be the first/i)).toBeTruthy();
  });

  it('does not claim the wall is empty when it could not be loaded', async () => {
    mockFetch({ '/api/slices': { status: 500, body: {} } });
    mount();
    expect(await screen.findByText(/load the wall/i)).toBeTruthy();
    expect(screen.queryByText(/be the first/i)).toBeNull();
  });
});
