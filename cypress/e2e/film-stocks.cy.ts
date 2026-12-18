import { activateKey, openRecipe, visitStudio } from '../support/commands';

const button = (name: string) => cy.get('button[aria-label="' + name + '"]');
const room = '.hx-stocks';
const choose = (text: string) => cy.contains(room + ' button', text).click();
const ready = () => cy.get('.fs-pair[aria-busy=false]', { timeout: 25000 }).should('be.visible');

describe('Personal film stocks', () => {
  it('versions a film without changing its starting strength or confusing its name with a starter', () => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'unifiedFilm', settings: { strength: 1 } }] });
    cy.get('.hx-title h2').should('have.text', 'test-recipe');
    button('Film stocks').click();
    choose('Save current edit');
    cy.get('.fs-controls input[aria-label=Strength]').should('have.value', '1');
    cy.get('.fs-controls input:not([type=range])').clear().type('Linen');
    choose('Save to My stocks');
    cy.contains('Saved in My stocks / Version 1');
    button('Back to library').click();
    button('Open My stock / Linen').should('exist');
    button('Open Linen').should('exist');
    activateKey('Escape');
    button('Film stocks').should('have.focus');
  });
  it('hides identities until reveal and resumes at the next unanswered pair', () => {
    visitStudio();
    cy.viewport(320, 640);
    button('Film stocks').click();
    choose('Blind comparison');
    ready();
    cy.get(room).should('not.contain', 'Linen');
    button('Choose A').click();
    ready();
    cy.reload();
    button('Film stocks').should('be.enabled').click();
    choose('Blind comparison');
    ready();
    cy.get('.fs-count').should('contain', 'Pair 02');
    cy.get('.fs-mat canvas').each($c => {
      const frame = $c.closest('.fs-pair')[0].getBoundingClientRect();
      const picture = $c[0].getBoundingClientRect();
      expect(picture.top).to.be.at.least(frame.top - 1);
      expect(picture.bottom).to.be.at.most(frame.bottom + 1);
    });
    choose('Reveal');
    choose('Reveal results');
    cy.get('.fs-results').should('contain', '1 pick').and('contain', 'Linen');
    choose('Review pairs');
    ready();
    choose('Open A');
    cy.contains('.fs-controls button', 'Apply to photo', { timeout: 25000 })
      .should('be.enabled')
      .click();
    button('Paint mask on Film').should('exist');
  });
  it('learns only after reveal and keeps alternatives reversible', () => {
    visitStudio();
    button('Film stocks').click();
    choose('Blind comparison');
    ready();
    cy.get('.fs-learn').should('not.exist');
    button('Choose A').click();
    ready();
    choose('Reveal');
    choose('Reveal results');
    choose('Learn from these picks');
    cy.contains('Saved to My taste');
    button('Browse named stocks').click();
    cy.get('.fs-favorites button').first().click();
    choose('Print');
    choose('Metered');
    cy.get('.fs-print input[aria-label=Paper]').should('exist');
    cy.contains('.fs-controls button', 'Apply to photo', { timeout: 25000 })
      .should('be.enabled')
      .click();
    button('Paint mask on Darkroom Print').should('exist');
    button('Explore recipe').click();
    cy.get('.re-tray[aria-busy=false]', { timeout: 25000 }).should('be.visible');
    button('Stage 1, Film').click();
    cy.contains('.hx-explorer button', 'Branch here').click();
    cy.contains('.hx-explorer button', 'Apply version', { timeout: 25000 })
      .should('be.enabled')
      .click();
    button('Explore recipe').should('have.focus');
    button('Undo').click();
    button('Paint mask on Darkroom Print').should('exist');
  });
});
