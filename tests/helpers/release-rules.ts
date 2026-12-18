// The list endpoint only identifies candidate rulesets. Coverage is in the detail response.
export const tagRule = { id: 7, target: 'tag', enforcement: 'active' };
export const tagPolicy = {
  ...tagRule,
  conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
  rules: ['creation', 'update', 'deletion'].map(type => ({ type })),
};

export const rulesetCases = `
  */rulesets[?]includes_parents=true*page=1) echo '${JSON.stringify([tagRule])}' ;;
  */rulesets/7[?]includes_parents=true) echo '${JSON.stringify(tagPolicy)}' ;;`;
