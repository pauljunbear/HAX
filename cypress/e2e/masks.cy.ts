import { activateKey, openRecipe, preview, visitStudio } from '../support/commands';

const dialog = '.hx-mask';
const action = (name: string) => cy.contains(dialog + ' button', name);
const result = '[aria-label="Masked result"]';
const read = (selector: string) => cy.get<HTMLCanvasElement>(selector + '[aria-busy=false]');
const stamp = () => {
  cy.get('[aria-label="Paint on photo"]').focus();
  activateKey('Enter');
};
const center = (el: HTMLCanvasElement) =>
  Array.from(el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data);

describe('Layer masks', () => {
  it('starts paint and erase on opposite sides and commits one reversible edit', () => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    const open = '[aria-label="Paint mask on Invert"]';
    cy.get(open).should('be.visible');
    let whole: number[], blank: number[];
    read(preview).then(([el]) => {
      whole = center(el);
    });
    cy.get(open).click();
    read(result).then(([el]) => {
      blank = center(el);
      expect(blank).not.to.deep.equal(whole);
    });
    action('Erase').click();
    read(result).should(([el]) => expect(center(el)).to.deep.equal(whole));
    action('Paint').click();
    cy.get('[aria-label="Undo stroke"]').should('be.disabled');
    read(result).should(([el]) => expect(center(el)).to.deep.equal(blank));
    stamp();
    read(result).should(([el]) => expect(center(el)).to.deep.equal(whole));
    cy.get('[aria-label="Undo stroke"]').click();
    action('Erase').click();
    stamp();
    read(result).should(([el]) => expect(center(el)).to.deep.equal(blank));
    action('Apply mask').click();
    cy.get('[aria-label="Edit mask on Invert"]').should('be.focused');
    read(preview).should(([el]) => expect(center(el)).to.deep.equal(blank));
    cy.get('[aria-label="Undo"]').click();
    read(preview).should(([el]) => expect(center(el)).to.deep.equal(whole));
    cy.get('[aria-label="Redo"]').click();
    cy.get('[aria-label="Edit mask on Invert"]').click();
    action('Clear').click();
    activateKey('Escape');
    read(preview).should(([el]) => expect(center(el)).to.deep.equal(blank));
    cy.get('[aria-label="Save to My looks"]').click();
    cy.get('[aria-label="Look name"]').clear().type('Painted negative{enter}');
    cy.get('[title="Apply Painted negative"]').should('be.visible');
    cy.get('[aria-label="Close my looks"]').click();
    cy.contains('nav button', 'My looks').click();
    cy.get('[aria-label="Painted negative"]').should('have.attr', 'aria-pressed', 'true');
  });

  it('copies an independent mask onto a texture and preserves it across a new print', () => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }, { effectId: 'pressScreen' }] });
    cy.get('[aria-label="Paint mask on Invert"]').click();
    stamp();
    action('Apply mask').click();
    cy.get('[aria-label="Paint mask on Press Screen"]').click();
    cy.get('[aria-label="Copy mask from layer"]').select('0');
    action('Invert').click();
    action('Apply mask').click();
    cy.get('.hx-lab-open').click();
    cy.contains('.hx-press button', 'Ripple').click();
    cy.contains('.hx-press button', 'Update texture', { timeout: 20000 })
      .should('be.enabled')
      .click();
    cy.get('[aria-label="Edit mask on Press Screen"]').click();
    action('Invert').should('have.attr', 'aria-pressed', 'true');
    action('Remove mask').click();
    cy.get('[aria-label="Edit mask on Invert"]').click();
    action('Invert').should('have.attr', 'aria-pressed', 'false');
  });
});
