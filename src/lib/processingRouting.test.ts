import { describe, expect, it } from 'vitest';
import {
  buildProcessingAssignmentOptions,
  getProcessingAssignmentLabel,
  getSeniorProcessorUserIdFromAssignmentGroup,
  isInHouseProcessingAssignmentGroup,
  normalizeProcessingAssignmentGroups,
  usesGroupsForSeniorOwnership,
} from './processingRouting';

const serahId = 'e724fb18-8ea4-4d00-8212-93aa366531ec';

describe('buildProcessingAssignmentOptions', () => {
  it('lists every active Sr Processor, keeping legacy keys for existing processors', () => {
    const options = buildProcessingAssignmentOptions([
      { id: 'kathy', name: 'Kathy Bui', role: 'PROCESSOR_SR', roles: ['PROCESSOR_SR'], active: true },
      { id: 'martin', name: 'Martin Bui', role: 'PROCESSOR_SR', roles: [], active: true },
      {
        id: serahId,
        name: 'Serah Rose Le',
        role: 'PROCESSOR_JR',
        roles: ['PROCESSOR_JR', 'MANAGER', 'PROCESSOR_SR'],
        active: true,
      },
      { id: 'former', name: 'Former Sr', role: 'PROCESSOR_SR', roles: [], active: false },
      { id: 'jr', name: 'Jr Only', role: 'PROCESSOR_JR', roles: ['PROCESSOR_JR'], active: true },
    ]);

    expect(options).toEqual([
      { value: 'KATHY_BUI', label: 'Kathy Bui', method: 'IN_HOUSE' },
      { value: 'MARTIN_SON_BUI', label: 'Martin Son Bui', method: 'IN_HOUSE' },
      { value: `SR_${serahId}`, label: 'Serah Rose Le', method: 'IN_HOUSE' },
      { value: 'THIRD_PARTY', label: 'Contract/3rd Party', method: 'THIRD_PARTY' },
    ]);
  });
});

describe('dynamic Sr Processor groups', () => {
  it('treats user-based Sr groups as valid in-house routing groups', () => {
    const group = `SR_${serahId}`;
    expect(isInHouseProcessingAssignmentGroup(group)).toBe(true);
    expect(isInHouseProcessingAssignmentGroup('THIRD_PARTY')).toBe(false);
    expect(isInHouseProcessingAssignmentGroup('SR_')).toBe(false);
    expect(getSeniorProcessorUserIdFromAssignmentGroup(group)).toBe(serahId);
    expect(normalizeProcessingAssignmentGroups(['JACK_NGO', group, 'BOGUS', group])).toEqual([
      'JACK_NGO',
      group,
    ]);
  });

  it('labels dynamic groups from the loaded options and legacy groups without them', () => {
    const options = [{ value: `SR_${serahId}`, label: 'Serah Rose Le', method: 'IN_HOUSE' as const }];
    expect(getProcessingAssignmentLabel(`SR_${serahId}`, options)).toBe('Serah Rose Le');
    expect(getProcessingAssignmentLabel('MINDY_NAGY', options)).toBe('Mindy Nagy');
  });

  it('only treats Sr-only users as owning their routing groups', () => {
    expect(usesGroupsForSeniorOwnership({ id: 'a', name: 'A', role: 'PROCESSOR_SR', roles: [] })).toBe(true);
    expect(
      usesGroupsForSeniorOwnership({
        id: serahId,
        name: 'Serah Rose Le',
        role: 'PROCESSOR_JR',
        roles: ['PROCESSOR_JR', 'PROCESSOR_SR'],
      })
    ).toBe(false);
  });
});
