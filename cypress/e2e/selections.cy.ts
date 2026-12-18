import { activateKey, openRecipe, visitStudio } from '../support/commands';

const brush = (label: string) => cy.contains('.hx-mask button', label);
const motion = (label: string) => cy.contains('.hx-mask-motion button', label);
const result = 'canvas[aria-label="Masked result"]';
const map = 'canvas[aria-label="Mask coverage"]';
const sample = '[aria-label^="Remove sample #"]';
const ready = () =>
  cy.get('[aria-label="Download motion"]', { timeout: 30000 }).should('be.enabled');
const stamp = () => {
  cy.get('[aria-label="Paint on photo"]').focus();
  activateKey('Enter');
};

describe('Selections and motion', () => {
  beforeEach(() => {
    visitStudio();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    cy.get('[aria-label="Paint mask on Invert"]').click();
    cy.get(result).should('have.attr', 'aria-busy', 'false');
  });

  it('displays only the layer input while picking and removes coverage when returning to Result', () => {
    brush('Color').click();
    cy.get('canvas[aria-label="Input to layer"]').should('be.visible');
    cy.get(result).should('have.css', 'display', 'none');
    cy.get('[aria-label^="Sample #"]').first().click();
    cy.get(sample).should('have.length', 1);
    brush('Mask').click();
    cy.get(map).should('be.visible');
    brush('Result').click();
    cy.get(map).should('have.css', 'display', 'none');
    cy.get(result).should('be.visible');
    cy.get(sample).click();
    brush('Apply mask').should('be.disabled');
    cy.get('[aria-label="Undo stroke"]').click();
    cy.get(sample).should('have.length', 1);
    brush('Replace').click();
    stamp();
    cy.get(sample).should('have.length', 1);
  });

  it('retains an animated selection when repainting the start with protected edges', () => {
    brush('Color').click();
    stamp();
    cy.get(sample).should('have.length', 1);
    brush('Animate mask').click();
    ready();
    motion('Grow').click();
    ready();
    cy.get('[aria-label="End scale"]').should('have.value', '150');
    motion('Apply motion').click();
    cy.get('[aria-label="Edit mask on Invert"]').click();
    brush('Clear').click();
    brush('Paint').click();
    brush('Protect edges').click();
    cy.get('[aria-label="Edge protection"]').should('have.value', '65');
    stamp();
    brush('Apply mask').click();
    cy.get('[aria-label="Animate mask on Invert"]').click();
    ready();
    cy.get('[aria-label="End scale"]').should('have.value', '150');
    cy.get('[aria-label="Go to start"]').click();
    cy.get('[aria-label="Mask progress"]').should('have.value', '0');
    motion('Remove motion').click();
    cy.get('.hx-mask-motion').should('not.exist');
    cy.get('[aria-label="Edit mask on Invert"]').should('be.visible');
  });
});

describe('Selection accuracy at full resolution', () => {
  it('samples real red or blue stripes instead of their purple downsample', () => {
    visitStudio();
    const stripes = document.createElement('canvas');
    stripes.width = 2880;
    stripes.height = 240;
    const g = stripes.getContext('2d')!;
    for (let x = 0; x < stripes.width; x++) {
      g.fillStyle = x % 2 ? 'blue' : 'red';
      g.fillRect(x, 0, 1, stripes.height);
    }
    cy.get('[data-testid="file-input"]').selectFile(
      {
        contents: Cypress.Buffer.from(stripes.toDataURL().split(',')[1], 'base64'),
        mimeType: 'image/png',
        fileName: 'stripes.png',
      },
      { force: true }
    );
    cy.get('[aria-label="Full resolution preview"]').click();
    openRecipe({ version: 1, layers: [{ effectId: 'invert' }] });
    cy.get('[aria-label="Paint mask on Invert"]').click();
    cy.get(result).should('have.attr', 'width', '2880');
    brush('Color').click();
    stamp();
    cy.get(sample)
      .invoke('attr', 'aria-label')
      .should('match', /#(FF0000|0000FF)$/);
    brush('Apply mask').click();
    cy.get<HTMLCanvasElement>('canvas[aria-label="Edited preview"][aria-busy=false]').should(
      ([el]) => {
        const data = el.getContext('2d')!.getImageData(0, 0, 2, 1).data;
        expect(el.width).to.equal(2880);
        expect(data[1] + data[5]).to.equal(255);
      }
    );
  });
});
