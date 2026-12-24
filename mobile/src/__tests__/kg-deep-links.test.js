import { resolveDeepLink, graphEntry } from '../navigation/deep-links';
import { resolveDestination } from '../navigation/deep-links';
import { navigateToScreen } from '../navigation/screen-registry';

describe('knowledge graph deep links', () => {
  test('infinibot://knowledge stays the Knowledge tab', () => {
    expect(resolveDeepLink('infinibot://knowledge')).toMatchObject({ tab: 'Knowledge' });
  });

  test('infinibot://knowledge/graph opens the native graph', () => {
    expect(resolveDeepLink('infinibot://knowledge/graph')).toMatchObject({ screen: 'KnowledgeGraphScreen', title: 'Knowledge Graph' });
    expect(resolveDeepLink('infinibot://graph')).toMatchObject({ screen: 'KnowledgeGraphScreen' });
  });

  test('infinibot://knowledge/<nodeId> focuses a node', () => {
    expect(resolveDeepLink('infinibot://knowledge/project:abc-123')).toMatchObject({ screen: 'KnowledgeGraphScreen', params: { focus: 'project:abc-123' } });
    expect(resolveDeepLink('infinibot://knowledge/graph/note%3Arow_1')).toMatchObject({ params: { focus: 'note:row_1' } });
    expect(resolveDeepLink('infinibot://knowledge/graph?focus=project:x&family=1')).toMatchObject({ params: { focus: 'project:x', family: true } });
  });

  test('knowledge/<screen> opens Knowledge-tab screens', () => {
    expect(resolveDeepLink('infinibot://knowledge/ideas')).toEqual({ tab: 'Knowledge', params: { screen: 'Ideas' }, title: 'Ideas' });
    expect(resolveDeepLink('infinibot://knowledge/research')).toMatchObject({ params: { screen: 'Research' } });
  });

  test('the web /knowledge-graph route and App Links land on the native screen', () => {
    expect(resolveDeepLink('/knowledge-graph')).toMatchObject({ screen: 'KnowledgeGraphScreen' });
    expect(resolveDeepLink('https://host.example/m/knowledge/project:p1')).toMatchObject({ params: { focus: 'project:p1' } });
  });

  test('infinibot://reports/<id> opens that report', () => {
    expect(resolveDeepLink('infinibot://reports/rpt_1')).toEqual({ screen: 'ReportsScreen', params: { reportId: 'rpt_1' }, title: 'Reports' });
    expect(resolveDeepLink('infinibot://reports')).toMatchObject({ screen: 'ReportsScreen' });
  });

  test('graphEntry without a node has no params', () => {
    const e = graphEntry(null);
    expect(e).toMatchObject({ screen: 'KnowledgeGraphScreen', title: 'Knowledge Graph' });
    expect(e.params).toBeUndefined();
  });

  test('the old Knowledge tab is Memory now; a node link opens the native graph page', () => {
    expect(resolveDestination('infinibot://knowledge')).toMatchObject({ screen: 'MemoryScreen' });
    const calls = [];
    expect(navigateToScreen({ navigate: (...a) => calls.push(a) }, resolveDestination('infinibot://knowledge/project:p1'))).toBe(true);
    expect(calls[0][0]).toBe('KnowledgeGraphModal');
    expect(calls[0][1]).toMatchObject({ focus: 'project:p1' });
  });
});
