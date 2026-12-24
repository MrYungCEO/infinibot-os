/**
 * BroadcastChannel name shared by the hand controller (InfiniBot window) and the
 * desktop orb's Hand button. Messages: {type:"toggle"|"on"|"off"} → controller;
 * {type:"state", enabled} ← controller. Kept in its own module so the small orb
 * bundle doesn't pull the controller in.
 */
export const HAND_CHANNEL = "infinibot-hand-control";
