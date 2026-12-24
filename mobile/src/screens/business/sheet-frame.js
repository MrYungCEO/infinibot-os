/**
 * One sheet, many pages. Opening a record from a record pushes a page and the
 * back arrow returns to it with whatever was typed still there. A single modal
 * is used on purpose: stacked native modals fail to present on iOS.
 */
import React, { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet, Button, HIT, SPACE, useUIKit } from '../../ui-kit';
import { useBiz } from './context';
import { BarIcon, T, Toast, useWide } from './kit';
import { themedStyles } from '../../theme/themed-styles';

const FrameContext = React.createContext({ depth: 0, top: true, onFoot: () => {} });

/** Title row, scrolling body and a pinned footer. Every sheet page renders one. */
export function SheetFrame({ title, eyebrow, subtitle, tags, footer, children, leading }) {
  const { back, close } = useBiz();
  const { depth, top, onFoot } = React.useContext(FrameContext);
  const [foot, setFoot] = useState(0);
  // The message sits above the buttons, so it never hides a confirmation.
  useEffect(() => { if (top) onFoot(footer ? foot : 0); }, [top, foot, Boolean(footer), onFoot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { colors, alpha } = useUIKit();
  return (
    <>
      <View style={styles.head}>
        {depth > 0 ? <BarIcon icon="chevron-back" label="Back" onPress={back} /> : leading || null}
        <View style={styles.headText}>
          {eyebrow ? <T v="label" tone="primary">{eyebrow}</T> : null}
          <T v="h2" lines={3} accessibilityRole="header">{title}</T>
          {subtitle ? <T v="small" tone="muted" lines={2}>{subtitle}</T> : null}
        </View>
        <BarIcon icon="close" label="Close" onPress={close} />
      </View>
      {tags ? <View style={styles.tags}>{tags}</View> : null}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} nestedScrollEnabled>
        {children}
      </ScrollView>
      {footer ? <View onLayout={(e) => setFoot(Math.round(e.nativeEvent.layout.height))} style={[styles.foot, { borderTopColor: alpha(colors.text, 0.1) }]}>{footer}</View> : null}
    </>
  );
}

/** A button that shares its row equally. */
export const WideButton = (props) => <View style={styles.half}><Button fullWidth {...props} /></View>;

export function SheetHost({ stack, pages, onClose }) {
  const wide = useWide();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A sheet that does not scroll itself gives its body no height limit, so the
  // pinned footer needs one here: handle (16) and body padding (16) included.
  const room = wide ? height - Math.max(insets.top, SPACE.sm) - Math.max(insets.bottom, SPACE.sm) - 34 : height * 0.92 - insets.bottom - 46;
  const { store, state } = useBiz();
  // Keep the last pages while the sheet slides out.
  const [shown, setShown] = useState(stack);
  useEffect(() => { if (stack.length) setShown(stack); }, [stack]);
  const [foot, setFoot] = useState(0);
  // Opening another page clears the last message unless it is an error or can be undone.
  const pageId = stack[stack.length - 1]?.id;
  const depth = useRef(0);
  useEffect(() => {
    const { toast } = store.get();
    if (stack.length > depth.current && toast && toast.tone !== 'err' && !toast.undo) store.dismissToast();
    depth.current = stack.length;
  }, [pageId, store]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = stack.length ? stack : shown;
  return (
    <BottomSheet visible={stack.length > 0} onClose={onClose} scroll={false} side={wide} sideWidth={460} maxHeightRatio={0.92} testID="business-sheet">
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={wide ? { height: room } : { maxHeight: room }}>
        {list.map((p, i) => {
          const Page = pages[p.page];
          const top = i === list.length - 1;
          return (
            <FrameContext.Provider key={p.id} value={{ depth: i, top, onFoot: setFoot }}>
              <View style={[styles.page, wide && { flex: 1 }, !top && { display: 'none' }]} accessibilityElementsHidden={!top} importantForAccessibility={top ? 'auto' : 'no-hide-descendants'}>
                <Page {...p.props} />
              </View>
            </FrameContext.Provider>
          );
        })}
      </KeyboardAvoidingView>
      {stack.length ? <Toast toast={state.toast} onDismiss={() => store.dismissToast()} bottom={foot + SPACE.md} /> : null}
    </BottomSheet>
  );
}

/** The question the web asks, with the same words, before the same call. */
export function ConfirmPage({ title, message, action, tone = 'danger', run }) {
  const { back } = useBiz();
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const go = async () => { setBusy(true); try { await run(); } finally { if (live.current) setBusy(false); } };
  return (
    <SheetFrame title={title} footer={(
      <>
        <WideButton title="Cancel" variant="ghost" onPress={back} disabled={busy}  />
        <WideButton title={action} variant={tone === 'danger' ? 'danger' : 'primary'} onPress={go} loading={busy}  testID="business-confirm" />
      </>
    )}>
      {message ? <T v="body" tone="muted">{message}</T> : null}
    </SheetFrame>
  );
}

export const styles = themedStyles(() => ({
  page: { flexShrink: 1, minHeight: 0 },
  head: { flexDirection: 'row', alignItems: 'flex-start', marginHorizontal: -SPACE.sm, paddingBottom: SPACE.xs, gap: 2 },
  headText: { flex: 1, minWidth: 0, minHeight: HIT.min, justifyContent: 'center', paddingHorizontal: 6 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: SPACE.sm },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: SPACE.md, paddingTop: SPACE.xs, paddingBottom: SPACE.md },
  foot: { flexDirection: 'row', gap: SPACE.sm, paddingTop: SPACE.md, borderTopWidth: StyleSheet.hairlineWidth },
  half: { flex: 1 },
  fields: { flexDirection: 'row', gap: SPACE.sm },
}));
