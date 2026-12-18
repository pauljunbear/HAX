import { zlibSync } from 'fflate';
import { openRecipe, visitStudio } from '../support/commands';

const tool = (title: string) => cy.contains('.hx-mask button', title);
const sky = {
  label: 'sky',
  width: 2,
  height: 1,
  alpha: Cypress.Buffer.from(zlibSync(Uint8Array.of(255, 0))).toString('base64'),
};

describe('Subject selections', () => {
  beforeEach(() => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    cy.get('[aria-label="Paint mask on Invert"]').click();
    cy.get('canvas[aria-label="Masked result"]').should('have.attr', 'aria-busy', 'false');
  });

  it('starts a positive selection even after Erase, keeps feather on refit and reopens without a new search', () => {
    cy.intercept('POST', '/api/local-subject', { body: sky }).as('find');
    tool('Erase').click();
    tool('Subject').click();
    tool('Sky').click();
    cy.wait('@find');
    tool('Invert').should('have.attr', 'aria-pressed', 'false');
    cy.get('[aria-label="Subject feather"]').focus();
    cy.press(Cypress.Keyboard.Keys.RIGHT);
    cy.get('[aria-label="Subject feather"]').should('have.value', '1');
    tool('Find again').click();
    cy.wait('@find');
    cy.get('[aria-label="Subject feather"]').should('have.value', '1');
    tool('Apply mask').click();
    cy.get('[aria-label="Edit mask on Invert"]').click();
    cy.get('[aria-label="Remove subject"]').click();
    tool('Apply mask').should('be.disabled');
    cy.get('[aria-label="Undo stroke"]').click();
    cy.get('[aria-label="Subject feather"]').should('have.value', '1');
    cy.get('@find.all').should('have.length', 2);
  });
  it('retains the last selection if a second search fails or is stopped', () => {
    cy.intercept('POST', '/api/local-subject', { body: sky });
    tool('Subject').click();
    tool('Sky').click();
    tool('Find again').should('be.visible');
    cy.intercept('POST', '/api/local-subject', { body: { empty: true } });
    cy.get('[aria-label="Describe a subject"]').type('airship{enter}');
    cy.contains('.hx-mask', 'No match').should('be.visible');
    cy.intercept('POST', '/api/local-subject', { delay: 600, body: { ...sky, label: 'face' } });
    tool('Faces').click();
    tool('Stop').click();
    cy.get('.hx-subject-status span').should('have.text', 'sky');
    tool('Apply mask').click();
    cy.get('[aria-label="Edit mask on Invert"]').click();
    cy.get('.hx-subject-status span').should('have.text', 'sky');
  });
});
